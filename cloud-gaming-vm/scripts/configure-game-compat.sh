#!/usr/bin/env bash
set -uo pipefail

GAME_APPID="${1:-${GAME_APPID:-}}"
if [ -z "${GAME_APPID}" ]; then
    exit 0
fi

STEAM_DIR="/home/gamer/.local/share/Steam"
STEAMAPPS_DIR="${STEAM_DIR}/steamapps"
MANIFEST="${STEAMAPPS_DIR}/appmanifest_${GAME_APPID}.acf"
CONFIG_VDF="${STEAM_DIR}/config/config.vdf"

if [ ! -f "${MANIFEST}" ]; then
    echo "[Compat] Manifesto ${MANIFEST} nao encontrado — pulando configuracao."
    exit 0
fi

GE_PROTON=$(ls -1 /home/gamer/.steam/root/compatibilitytools.d/ 2>/dev/null | grep -i "^GE-Proton" | head -n 1 || true)

if ! command -v python3 >/dev/null 2>&1; then
    echo "[Compat] python3 ausente — garantindo StateFlags=4 no manifesto."
    sed -i 's/"StateFlags"\s*"[0-9]*"/"StateFlags"\t\t"4"/' "${MANIFEST}" || true
    exit 0
fi

python3 - "${GAME_APPID}" "${MANIFEST}" "${STEAMAPPS_DIR}" "${CONFIG_VDF}" "${GE_PROTON}" << 'PYEOF'
import os
import re
import sys

appid, manifest_path, steamapps_dir, config_vdf_path, ge_proton = sys.argv[1:6]

with open(manifest_path, "r", encoding="utf-8", errors="ignore") as f:
    manifest_text = f.read()

m_dir = re.search(r'"installdir"\s+"([^"]+)"', manifest_text, re.IGNORECASE)
install_dir = m_dir.group(1) if m_dir else ""
game_path = os.path.join(steamapps_dir, "common", install_dir) if install_dir else ""

has_explicit_linux = bool(re.search(r'"cloudrig_platform"\s+"linux_native"', manifest_text, re.IGNORECASE))
has_explicit_win = bool(re.search(r'"cloudrig_platform"\s+"windows_proton"', manifest_text, re.IGNORECASE))

def detect_platform():
    if has_explicit_linux:
        return "linux_native"
    if has_explicit_win:
        return "windows_proton"
    if not game_path or not os.path.isdir(game_path):
        return "windows_proton"

    exe_count = 0
    elf_count = 0
    for root, dirs, files in os.walk(game_path):
        depth = root[len(game_path):].count(os.sep)
        if depth > 3:
            dirs[:] = []
            continue
        for fn in files:
            low = fn.lower()
            full = os.path.join(root, fn)
            if low.endswith(".exe"):
                exe_count += 1
            elif not low.endswith((".dll", ".so", ".sh", ".txt", ".json", ".vdf", ".pak", ".bin", ".dat", ".png", ".jpg")):
                try:
                    if os.access(full, os.X_OK) and os.path.getsize(full) > 65536:
                        with open(full, "rb") as bf:
                            if bf.read(4) == b"\x7fELF":
                                elf_count += 1
                except OSError:
                    pass
    if elf_count > 0 and exe_count == 0:
        return "linux_native"
    return "windows_proton"

platform = detect_platform()
print(f"[Compat] AppID={appid} installdir='{install_dir}' plataforma detectada={platform} proton='{ge_proton}'")

# Garante StateFlags=4 e AutoUpdateBehavior=1 no manifesto
manifest_text = re.sub(r'("StateFlags"\s+)"\d+"', r'\1"4"', manifest_text)
if re.search(r'"AutoUpdateBehavior"\s+"\d+"', manifest_text):
    manifest_text = re.sub(r'("AutoUpdateBehavior"\s+)"\d+"', r'\1"1"', manifest_text)

def set_block_kv(text, block_name, kv_pairs):
    pattern = re.compile(r'("' + re.escape(block_name) + r'"\s*\{)([^}]*)(\})', re.DOTALL)
    m = pattern.search(text)
    if m:
        body = m.group(2)
        for k, v in kv_pairs.items():
            body = re.sub(r'\n?\s*"' + re.escape(k) + r'"\s+"[^"]*"', '', body)
            if v is not None:
                body = body.rstrip() + f'\n\t\t"{k}"\t\t"{v}"\n\t'
        return text[:m.start()] + m.group(1) + body + m.group(3) + text[m.end():]
    else:
        entries = "".join(f'\t\t"{k}"\t\t"{v}"\n' for k, v in kv_pairs.items() if v is not None)
        if not entries:
            return text
        idx = text.rfind("}")
        if idx != -1:
            return text[:idx] + f'\t"{block_name}"\n\t{{\n{entries}\t}}\n' + text[idx:]
        return text

if platform == "windows_proton":
    kv = {"platform_override_dest": "linux", "platform_override_source": "windows"}
    manifest_text = set_block_kv(manifest_text, "UserConfig", kv)
    manifest_text = set_block_kv(manifest_text, "MountedConfig", kv)
else:
    kv = {"platform_override_dest": None, "platform_override_source": None}
    manifest_text = set_block_kv(manifest_text, "UserConfig", kv)
    manifest_text = set_block_kv(manifest_text, "MountedConfig", kv)

with open(manifest_path, "w", encoding="utf-8") as f:
    f.write(manifest_text)

# Atualiza CompatToolMapping no config.vdf da Steam
if ge_proton and os.path.isfile(config_vdf_path):
    with open(config_vdf_path, "r", encoding="utf-8", errors="ignore") as f:
        cv = f.read()

    def replace_or_insert_compat(text, app_key, proton_name, priority):
        app_block = (
            f'\t\t\t\t\t"{app_key}"\n'
            f'\t\t\t\t\t{{\n'
            f'\t\t\t\t\t\t"name"\t\t"{proton_name}"\n'
            f'\t\t\t\t\t\t"config"\t\t""\n'
            f'\t\t\t\t\t\t"priority"\t\t"{priority}"\n'
            f'\t\t\t\t\t}}\n'
        )
        m_ctm = re.search(r'"CompatToolMapping"\s*\{', text)
        if not m_ctm:
            m_steam = re.search(r'"Steam"\s*\{', text)
            if not m_steam:
                return text
            ins = f'\n\t\t\t\t"CompatToolMapping"\n\t\t\t\t{{\n{app_block}\t\t\t\t}}\n'
            return text[:m_steam.end()] + ins + text[m_steam.end():]

        # Encontra o fechamento correspondente de CompatToolMapping
        start = m_ctm.end()
        depth = 1
        pos = start
        while pos < len(text) and depth > 0:
            if text[pos] == "{":
                depth += 1
            elif text[pos] == "}":
                depth -= 1
            pos += 1
        inner = text[start:pos - 1]
        # Remove entrada anterior para app_key
        inner = re.sub(r'\s*"' + re.escape(app_key) + r'"\s*\{[^}]*\}', '', inner, flags=re.DOTALL)
        if proton_name is not None:
            inner = inner.rstrip() + "\n" + app_block + "\t\t\t\t"
        return text[:start] + inner + text[pos - 1:]

    cv = replace_or_insert_compat(cv, "0", ge_proton, "75")
    if platform == "windows_proton":
        cv = replace_or_insert_compat(cv, appid, ge_proton, "250")
    else:
        cv = replace_or_insert_compat(cv, appid, None, "0")

    with open(config_vdf_path, "w", encoding="utf-8") as f:
        f.write(cv)
    print(f"[Compat] config.vdf atualizado para AppID={appid} ({platform}).")
PYEOF

chown gamer:gamer "${MANIFEST}" "${CONFIG_VDF}" 2>/dev/null || true
