#!/usr/bin/env bash
set -uo pipefail

APPID="${1:-}"
PLATFORM_MODE="${2:-auto}"   # auto | linux | windows
STEAM_USER="${3:-}"
RCLONE_REMOTE="${4:-gdrive:cloud-gaming}"
GAME_NAME_HINT="${5:-}"

BASE_DIR="/var/lib/cloudrig-packer"
WORK_ROOT="${BASE_DIR}/work"
STATUS_FILE="${BASE_DIR}/status.json"
LOG_FILE="${BASE_DIR}/current-job.log"
LOCK_FILE="${BASE_DIR}/job.lock"
RCLONE_CFG="/home/ubuntu/.config/rclone/rclone.conf"

mkdir -p "${BASE_DIR}" "${WORK_ROOT}"

write_status() {
    local state="$1"
    local percent="$2"
    local message="$3"
    local err="${4:-}"
    local platform="${5:-${CHOSEN_PLATFORM:-}}"
    jq -n \
        --arg state "$state" \
        --arg appid "$APPID" \
        --arg name "${GAME_NAME:-${GAME_NAME_HINT:-AppID ${APPID}}}" \
        --arg platform "$platform" \
        --argjson percent "$percent" \
        --arg message "$message" \
        --arg error "$err" \
        --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{state: $state, appid: $appid, name: $name, platform: $platform, percent: $percent, message: $message, error: $error, updated_at: $ts}' \
        > "${STATUS_FILE}.tmp" && mv "${STATUS_FILE}.tmp" "${STATUS_FILE}"
}

fail_job() {
    local msg="$1"
    echo "[ERRO] ${msg}"
    write_status "error" 0 "${msg}" "${msg}"
    rm -rf "${WORK_ROOT}/${APPID}" 2>/dev/null || true
    exit 1
}

exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
    echo "Outro empacotamento ja esta em andamento no servidor Oracle."
    exit 2
fi

: > "${LOG_FILE}"
exec > >(tee -a "${LOG_FILE}") 2>&1

if [ -z "${APPID}" ] || ! [[ "${APPID}" =~ ^[0-9]+$ ]]; then
    fail_job "AppID invalido: '${APPID}'"
fi
if [ -z "${STEAM_USER}" ]; then
    fail_job "Usuario Steam (PACKER_STEAM_USER) nao informado."
fi
if [ ! -f "${RCLONE_CFG}" ]; then
    fail_job "Configuracao do rclone ausente em ${RCLONE_CFG}."
fi

GAME_NAME="${GAME_NAME_HINT:-AppID ${APPID}}"
CHOSEN_PLATFORM="${PLATFORM_MODE}"
WORK_DIR="${WORK_ROOT}/${APPID}"
rm -rf "${WORK_DIR}"
mkdir -p "${WORK_DIR}"

write_status "checking" 5 "Consultando metadados oficiais do AppID ${APPID} na Steam..."

# 1. Consulta metadados (nome, installdir e oslist) via steamcmd anonimo (rapido e seguro)
APP_INFO=$(/usr/games/steamcmd +login anonymous +app_info_update 1 +app_info_print "${APPID}" +quit 2>/dev/null || true)

PARSED_NAME=$(printf '%s\n' "${APP_INFO}" | awk -F'"' '/"name"[[:space:]]+"/{print $4; exit}' || true)
[ -n "${PARSED_NAME}" ] && GAME_NAME="${PARSED_NAME}"

OSLIST=$(printf '%s\n' "${APP_INFO}" | awk -F'"' '/"oslist"[[:space:]]+"/{print $4; exit}' || true)

if [ "${PLATFORM_MODE}" = "auto" ]; then
    if echo "${OSLIST}" | grep -qi "linux"; then
        CHOSEN_PLATFORM="linux"
    else
        CHOSEN_PLATFORM="windows"
    fi
fi

echo "[OraclePacker] AppID=${APPID} Name='${GAME_NAME}' oslist='${OSLIST}' chosen='${CHOSEN_PLATFORM}'"
write_status "downloading" 10 "Baixando '${GAME_NAME}' (${CHOSEN_PLATFORM}) direto da Steam CDN..."

run_steamcmd_download() {
    local target_os="$1"
    local dl_log="${BASE_DIR}/steamcmd-${APPID}.log"
    : > "${dl_log}"

    /usr/games/steamcmd \
        +@sSteamCmdForcePlatformType "${target_os}" \
        +force_install_dir "${WORK_DIR}/game" \
        +login "${STEAM_USER}" \
        +app_update "${APPID}" validate \
        +quit </dev/null > "${dl_log}" 2>&1 &
    local pid=$!

    while kill -0 "${pid}" 2>/dev/null; do
        if grep -qiE "Cached credentials not found|Invalid Password|Two-factor code|Steam Guard" "${dl_log}" 2>/dev/null; then
            kill -TERM "${pid}" 2>/dev/null || true
            wait "${pid}" 2>/dev/null || true
            return 42
        fi
        local prog_line
        prog_line=$(grep -E "Update state.*progress:" "${dl_log}" 2>/dev/null | tail -n 1 || true)
        if [ -n "${prog_line}" ]; then
            local pct
            pct=$(echo "${prog_line}" | sed -n 's/.*progress:[[:space:]]*\([0-9]*\).*/\1/p')
            if [ -n "${pct}" ]; then
                if echo "${prog_line}" | grep -qi "verifying"; then
                    local mapped=$(( 58 + (pct * 8) / 100 ))
                    write_status "downloading" "${mapped}" "Verificando integridade de '${GAME_NAME}' (${target_os}): ${pct}%..." "" "${target_os}"
                elif echo "${prog_line}" | grep -qi "downloading\|staging\|committing"; then
                    local mapped=$(( 10 + (pct * 48) / 100 ))
                    write_status "downloading" "${mapped}" "Baixando '${GAME_NAME}' (${target_os}) da Steam CDN: ${pct}%..." "" "${target_os}"
                fi
            fi
        fi
        sleep 2
    done

    wait "${pid}"
    local rc=$?
    cat "${dl_log}"
    if grep -qi "Invalid platform" "${dl_log}" 2>/dev/null; then
        return 43
    fi
    if grep -qiE "Cached credentials not found|Invalid Password|FAILED login|No subscription" "${dl_log}" 2>/dev/null; then
        if grep -qi "No subscription" "${dl_log}" 2>/dev/null; then
            return 44
        fi
        return 42
    fi
    return "${rc}"
}

run_steamcmd_download "${CHOSEN_PLATFORM}"
DL_RC=$?

if [ "${DL_RC}" -eq 43 ] && [ "${CHOSEN_PLATFORM}" = "linux" ]; then
    echo "[OraclePacker] AppID ${APPID} nao possui build Linux valido; alternando automaticamente para Windows (GE-Proton)..."
    CHOSEN_PLATFORM="windows"
    write_status "downloading" 12 "Alternando '${GAME_NAME}' para versão Windows (GE-Proton)..." "" "windows"
    run_steamcmd_download "windows"
    DL_RC=$?
fi

if [ "${DL_RC}" -eq 42 ]; then
    fail_job "Sessão Steam no servidor Oracle não autenticada ou expirada. Clique em 'Autorizar Steam no Servidor Oracle' primeiro."
fi
if [ "${DL_RC}" -eq 44 ]; then
    fail_job "A conta '${STEAM_USER}' não possui licença (No subscription) para o AppID ${APPID}."
fi

MANIFEST_SRC="${WORK_DIR}/game/steamapps/appmanifest_${APPID}.acf"
if [ ! -f "${MANIFEST_SRC}" ]; then
    fail_job "Download encerrado (código ${DL_RC}), mas ${MANIFEST_SRC} não foi gerado pela Steam."
fi

# 2. Ler installdir e nome real do manifesto e montar arvore steamapps/{appmanifest,common/<installdir>} via mv instantaneo (0 copia extra!)
INSTALL_DIR=$(awk -F'"' '/"installdir"[[:space:]]+"/{print $4; exit}' "${MANIFEST_SRC}")
REAL_NAME=$(awk -F'"' '/"name"[[:space:]]+"/{print $4; exit}' "${MANIFEST_SRC}")
[ -n "${REAL_NAME}" ] && GAME_NAME="${REAL_NAME}"

if [ -z "${INSTALL_DIR}" ]; then
    fail_job "Campo installdir ausente em ${MANIFEST_SRC}."
fi

STAGE_DIR="${WORK_DIR}/stage"
mkdir -p "${STAGE_DIR}/common"
mv "${MANIFEST_SRC}" "${STAGE_DIR}/appmanifest_${APPID}.acf"
rm -rf "${WORK_DIR}/game/steamapps"
mv "${WORK_DIR}/game" "${STAGE_DIR}/common/${INSTALL_DIR}"
MANIFEST="${STAGE_DIR}/appmanifest_${APPID}.acf"

PLATFORM_TAG="linux_native"
if [ "${CHOSEN_PLATFORM}" = "windows" ]; then
    PLATFORM_TAG="windows_proton"
fi

write_status "patching" 68 "Ajustando manifesto (${PLATFORM_TAG}) de '${GAME_NAME}'..." "" "${PLATFORM_TAG}"

python3 - "${MANIFEST}" "${PLATFORM_TAG}" << 'PYEOF'
import re, sys
manifest_path, platform_tag = sys.argv[1], sys.argv[2]
with open(manifest_path, "r", encoding="utf-8", errors="ignore") as f:
    text = f.read()

text = re.sub(r'("StateFlags"\s+)"\d+"', r'\1"4"', text)
text = re.sub(r'\n?\s*"cloudrig_platform"\s+"[^"]*"', '', text)
idx = text.rfind("}")
if idx != -1:
    text = text[:idx] + f'\t"cloudrig_platform"\t\t"{platform_tag}"\n' + text[idx:]

if platform_tag == "windows_proton":
    for blk in ("UserConfig", "MountedConfig"):
        pat = re.compile(r'("' + blk + r'"\s*\{)([^}]*)(\})', re.DOTALL)
        m = pat.search(text)
        if m:
            body = m.group(2)
            for k, v in (("platform_override_dest", "linux"), ("platform_override_source", "windows")):
                body = re.sub(r'\n?\s*"' + k + r'"\s+"[^"]*"', '', body)
                body = body.rstrip() + f'\n\t\t"{k}"\t\t"{v}"\n\t'
            text = text[:m.start()] + m.group(1) + body + m.group(3) + text[m.end():]
        else:
            idx2 = text.rfind("}")
            if idx2 != -1:
                text = text[:idx2] + f'\t"{blk}"\n\t{{\n\t\t"platform_override_dest"\t\t"linux"\n\t\t"platform_override_source"\t\t"windows"\n\t}}\n' + text[idx2:]

with open(manifest_path, "w", encoding="utf-8") as f:
    f.write(text)
PYEOF

# Calcula tamanho descomprimido em GB
UNPACKED_BYTES=$(du -sb "${STAGE_DIR}/common/${INSTALL_DIR}" | awk '{print $1}')
SIZE_GB=$(python3 -c "print(round(${UNPACKED_BYTES:-0} / (1024**3), 2))")

# 3. Streaming tar | zstd | rclone direto para o Google Drive (sem duplicar espaço em disco!)
write_status "uploading" 72 "Compactando (zstd) e enviando '${GAME_NAME}' (${SIZE_GB} GB) para o Google Drive..." "" "${PLATFORM_TAG}"

REMOTE_TMP="${RCLONE_REMOTE}/games/${APPID}.tar.zst.tmp"
REMOTE_FINAL="${RCLONE_REMOTE}/games/${APPID}.tar.zst"

if ! tar -C "${STAGE_DIR}" -cf - "appmanifest_${APPID}.acf" "common/${INSTALL_DIR}" \
    | zstd -3 -T0 \
    | rclone rcat --config "${RCLONE_CFG}" --drive-chunk-size 64M "${REMOTE_TMP}"; then
    fail_job "Falha ao compactar/enviar ${APPID}.tar.zst para o Google Drive."
fi

write_status "uploading" 94 "Finalizando arquivo no Google Drive..." "" "${PLATFORM_TAG}"
rclone moveto --config "${RCLONE_CFG}" "${REMOTE_TMP}" "${REMOTE_FINAL}" || fail_job "Falha ao renomear ${REMOTE_FINAL} no Drive."

PACKED_BYTES=$(rclone size --json --config "${RCLONE_CFG}" "${REMOTE_FINAL}" 2>/dev/null | jq -r '.bytes // 0' || echo "0")
PACKED_GB=$(python3 -c "print(round(${PACKED_BYTES:-0} / (1024**3), 2))")

# 4. Atualizar catalog.json no Google Drive
write_status "catalog" 97 "Atualizando catalog.json no Google Drive..." "" "${PLATFORM_TAG}"

CAT_TMP="${BASE_DIR}/catalog.json"
rclone cat --config "${RCLONE_CFG}" "${RCLONE_REMOTE}/catalog.json" > "${CAT_TMP}" 2>/dev/null || echo "[]" > "${CAT_TMP}"

python3 - "${CAT_TMP}" "${APPID}" "${GAME_NAME}" "${SIZE_GB}" "${PACKED_GB}" "${PLATFORM_TAG}" << 'PYEOF'
import datetime, json, sys
cat_path, appid, name, size_gb, packed_gb, platform_tag = sys.argv[1:7]
try:
    with open(cat_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, list):
        data = data.get("games", []) if isinstance(data, dict) else []
except Exception:
    data = []

rec = {
    "appid": str(appid),
    "name": name,
    "archive": f"{appid}.tar.zst",
    "size_gb": float(size_gb),
    "packed_size_gb": float(packed_gb),
    "platform": platform_tag,
    "cover_url": f"https://cdn.akamai.steamstatic.com/steam/apps/{appid}/library_600x900.jpg",
    "updated_at": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
}

data = [g for g in data if str(g.get("appid")) != str(appid)]
data.append(rec)
data.sort(key=lambda g: str(g.get("name", "")).lower())

with open(cat_path, "w", encoding="utf-8") as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write("\n")
PYEOF

rclone copyto --config "${RCLONE_CFG}" "${CAT_TMP}" "${RCLONE_REMOTE}/catalog.json" || fail_job "Falha ao salvar catalog.json no Drive."

# 5. Limpar pasta temporaria na Oracle VM para manter os 138 GB livres
rm -rf "${WORK_DIR}" "${BASE_DIR}/steamcmd-${APPID}.log"

write_status "done" 100 "Pronto! '${GAME_NAME}' (${PLATFORM_TAG}, ${PACKED_GB} GB) publicado no Google Drive!" "" "${PLATFORM_TAG}"
echo "[OraclePacker] Concluido com sucesso: AppID=${APPID} (${GAME_NAME})"
