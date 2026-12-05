# Cloud Gaming Sob Demanda (1 Clique)

Infraestrutura pessoal completa de **Cloud Gaming efêmero sob demanda** para Windows 11 integrando **Vast.ai**, **Docker (GHCR via GitHub Actions)**, **Sunshine + Moonlight**, **Tailscale**, **Google Drive (`rclone`)** e **Steam + GE-Proton**.

---

## Estrutura do Monorepo

- `cloud-gaming-vm/`: Imagem base Ubuntu 24.04 (`Dockerfile`), configurações headless NVIDIA/Xorg/Sunshine/PulseAudio e scripts dinâmicos (`onstart.sh`, `shutdown.sh`, `watchdog.sh`, `save-auth-state.sh`).
- `.github/workflows/build-vm-image.yml`: Pipeline CI/CD que compila e publica automaticamente a imagem pesada no **GitHub Container Registry (`ghcr.io`)** sem precisar instalar Docker Desktop no seu PC.
- `cloud-gaming-launcher/`: Aplicativo Desktop **Electron** para Windows 11 + empacotador `.tar.zst` nativo (`tools/pack-game.js` e integrado na interface).

---

## Roteiro Passo a Passo de Implantação

### Fase 1 — Contas, Ferramentas Locais e Google Drive

1. **Instale o `rclone` e o `Moonlight` no Windows 11** (no PowerShell):
   ```powershell
   winget install Rclone.Rclone
   winget install MoonlightGameStreamingProject.Moonlight
   ```
2. **Credencial OAuth Própria no Google Drive (Máxima Velocidade)**:
   - Acesse o [Google Cloud Console](https://console.cloud.google.com/), crie um projeto gratuito, ative a **Google Drive API** e gere um **Client ID** e **Client Secret** (tipo *App para computador*).
   - Execute `rclone config` no terminal, crie um novo remote chamado **`gdrive`** (`drive`), informe seu `client_id` e `client_secret` próprios e conclua o login no navegador.
   - Crie a pasta raiz na nuvem:
     ```powershell
     rclone mkdir gdrive:cloud-gaming
     ```
3. **Tailscale (Chave Efêmera & Reutilizável)**:
   - No painel [Tailscale Admin -> Settings -> Keys](https://login.tailscale.com/admin/settings/keys), clique em **Generate auth key...**
   - Marque **Reusable** e **Ephemeral** e copie a chave `tskey-auth-...`.
4. **Vast.ai**:
   - Crie sua conta em [cloud.vast.ai](https://cloud.vast.ai/), adicione um saldo pré-pago inicial (ex.: US$ 5) e copie sua **API Key** em *Account -> API Keys*.

---

### Fase 2 — Publicação da Imagem no GHCR e Pareamento Único (Zero-PIN + Zero-Login)

1. **Suba este repositório para o seu GitHub** (pode ser privado):
   ```powershell
   cd c:\DEVS\pojetoCloud
   git init
   git add .
   git commit -m "feat: sistema completo de cloud gaming sob demanda"
   git branch -M main
   git remote add origin https://github.com/<SEU_USUARIO>/<SEU_REPO>.git
   git push -u origin main
   ```
2. Na aba **Actions** do GitHub, aguarde o workflow **Build & Push Cloud Gaming VM Image (GHCR)** concluir (~6–10 min).
   - Em *Packages* no seu perfil do GitHub (`cloud-gaming-vm`), em *Package settings*, defina a visibilidade como **Public** (para que qualquer host da Vast.ai puxe a imagem direto em alta velocidade sem autenticação extra).
3. **Abra o Launcher Desktop no Windows 11** (basta dar 2 cliques em `Iniciar-Launcher.bat` na raiz do projeto, ou pelo PowerShell usando `npm.cmd`):
   ```powershell
   cd c:\DEVS\pojetoCloud\cloud-gaming-launcher
   npm.cmd install
   npm.cmd start
   ```
4. Na aba **⚙️ Configurações**, preencha:
   - `VAST_API_KEY`
   - `TAILSCALE_AUTH_KEY`
   - `DOCKER_IMAGE` (`ghcr.io/<seu_usuario_em_minusculas>/cloud-gaming-vm:latest`)
   - Clique em **Salvar Configurações**.
5. Vá até a aba **🛡️ Diagnóstico & Setup** e execute o assistente único:
   - Clique em **🚀 Subir VM de Pareamento Inicial**.
   - Quando o painel indicar `MODO PAREAMENTO PRONTO`, clique em **1. Parear Moonlight Automaticamente (Zero-PIN)**.
   - Clique em **2. Abrir Desktop**, faça login na janela da Steam marcando **"Lembrar de mim"** e aguarde sua biblioteca aparecer.
   - Clique em **3. Salvar Estado no Drive & Destruir VM**. Pronto: `sunshine_state.json` e `steam_auth.tar.zst` ficam salvos no seu Google Drive para todas as futuras sessões!

---

### Fase 3 — Empacotar Jogos da sua Steam Local

Você pode empacotar qualquer jogo instalado na sua Steam do Windows 11 de duas formas:

- **Pela Interface Visual**: Abra a aba **📦 Empacotar Jogo Local** e clique em **Empacotar & Enviar** ao lado do título desejado.
- **Via Linha de Comando**:
  ```powershell
  cd c:\DEVS\pojetoCloud\cloud-gaming-launcher
  npm.cmd run pack -- --list
  npm.cmd run pack -- <AppID>
  ```

---

### Fase 4 & 5 — Jogar com 1 Clique e Proteção Anti-Esquecimento

1. Na aba **🎮 Biblioteca na Nuvem**, clique em **▶ Conectar (1 Clique)** no jogo escolhido.
   - *Dica*: Se for jogar um título que exija controle Xbox/PlayStation com analógicos via kernel `/dev/uinput`, ative a chave **Modo Controle KVM** no canto inferior esquerdo antes de conectar.
2. O aplicativo aluga a melhor RTX disponível até o seu teto (`US$ 0,10/h`), extrai o jogo e os saves via *streaming pipe* na memória e abre o **Moonlight** em tela cheia automaticamente.
3. Ao terminar de jogar, basta **fechar o jogo / janela do Moonlight**:
   - O Launcher executa `shutdown.sh` via SSH sobre o Tailscale, envia `saves_<AppID>.tar.zst` para o Google Drive e destrói a instância na Vast.ai no mesmo segundo.
   - Caso sua internet ou energia caia, o `watchdog.sh` interno da VM faz o backup dos saves e autodestrói a máquina após 15 minutos sem conexão ativa.
