# opencode-thinking-translate

OpenCode Desktop 侧边栏的「思维链翻译」插件：把当前会话里模型输出的思维链（thinking / reasoning）按需翻译成中文（或其他目标语言）。

- 默认折叠成一行，**点开某段才翻译那一段**（按需翻译，不会把整段会话都翻一遍）
- 支持 **Bing**、**Google**（免费网页接口，免配置）和 **OpenAI 兼容**通道（本地 Ollama / LM Studio，或任意云端 API，可添加多条）
- **分片并行**：长思维链按段落 / 句子切片（围栏代码块不翻译），各片分给启用的引擎同时翻，某片某引擎失败自动换引擎重试，最后按原顺序拼回
- 不替换、不写回会话消息；侧栏显示译文，支持缓存（同一段不重复请求）
- 设置页可切换目标语言、引擎开关、代理、自动翻译开关、OpenAI 兼容引擎列表

## 安装

插件目录放在 `~/.config/opencode/plugins/opencode-thinking-translate`，OpenCode 会自动发现本地插件目录。

装好／更新后在 Desktop 里打开 **Settings → Extensions → Plugins**，找到「思维链翻译」点 **Reload**（或者重启 Desktop）。首次运行会请求授权 `server-rpc` 能力。

## 使用

- 在会话里打开侧边栏的 **思维链翻译** 面板（或按 `mod+alt+t` 切换）
- 面板里每段思维链默认折叠成一行，点击展开 → 自动翻译该段 → 显示译文；再点收起
- 顶部：`展开全部 / 全部折叠`、`全部翻译`（主动翻译所有段，失败的可重试）
- 设置页（Settings → Plugins → 思维链翻译）：
  - **目标语言**：简体中文 / 繁體中文 / English / 日本語 / 한국어 / Français / Deutsch / Español / Русский
  - **Bing 翻译（免费）**、**Google 翻译（免费）** 开关
  - **自动翻译**（默认关）：打开后面板可见时自动翻最新 10 段
  - **代理**（可选）：如 `http://127.0.0.1:7897`，Google 等引擎需要时使用
  - **OpenAI 兼容引擎**：可添加多条（名称、Base URL、API Key、模型、启用开关），比如 `http://localhost:11434/v1` + `qwen2.5:7b`（Ollama）

## 引擎说明

| 引擎 | 接口 | 说明 |
| --- | --- | --- |
| bing | `ttranslatev3` 网页接口 | 免 key，国内可直连（cn.bing.com 优先） |
| google | `translate_a/single?client=gtx` | 免 key，部分网络出口 IP 会被 Google 拦截（HTTP 429），需换节点或走代理 |
| openai | `POST {baseURL}/chat/completions` | OpenAI 兼容；本地模型或云端 API 都走这里 |

某片在某个引擎失败会自动换下一个引擎；全部失败才在该段显示错误。

## 开发

```sh
node --test        # 16 个测试：切片、引擎解析、并行调度/失败转移、GUI 冒烟、i18n key
node --check init.js
```

目录：

```
index.js / rpc.js / plugin.toml / init.js / locales/   # 本地插件约定布局（无 exports）
src/          # Server part：RPC、引擎、切片、并行调度
src/engines/  # bing.js / google.js / openai.js
test/         # node:test
```

## 限制

- Bing / Google 是网页免费接口，不是官方 API，可能限流或改动；失败会显示错误，可重试或换引擎
- 翻译发生在服务端（RPC），窗口不直接访问外部接口
- GUI 插件 API 为实验性（Psychoscript，contract 1.22）

## License

MIT。Bing 适配实现参考 `XH-Jie666/opencode-reasoning-translate`（MIT）。
