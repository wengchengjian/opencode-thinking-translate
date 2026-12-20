# opencode-thinking-translate

OpenCode Desktop 侧边栏的「思维链翻译」插件：把当前会话里模型输出的思维链（thinking / reasoning）按需翻译成中文（或其他目标语言）。

- 侧栏列表**降序**（最新的思维链在最上面），默认折叠成一行，**点开某段才翻译那一段**
- 支持 **Bing**、**Google**（免费网页接口，免配置）、**本地 Ollama 翻译模型**（自动启动 `ollama serve`）和 **OpenAI 兼容**通道（LM Studio / 云端 API，可添加多条）
- **分片并行**：长思维链按段落 / 句子切片（围栏代码块不翻译），各片分给启用的引擎同时翻，某片某引擎失败自动换引擎重试，最后按原顺序拼回
- **引擎健康熔断**：连不上 / 限流的引擎会被冷却（指数退避），不会每次都卡在它上面等超时
- 不替换、不写回会话消息；侧栏显示译文，支持缓存（同一段不重复请求）
- 设置页可切换目标语言、引擎开关、代理、自动翻译开关、本地 Ollama 模型、OpenAI 兼容引擎列表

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
  - **本地翻译模型（Ollama）**：启用开关、**模型下拉框**（列出已安装模型 + 推荐候选；选中未安装的会自动 `ollama pull` 下载并显示进度，完成后自动可用）、Ollama 地址（默认 `http://127.0.0.1:11434`）、自动启动开关（Ollama 没跑时自动后台执行 `ollama serve`，设置里的代理会一并传给 `ollama serve` 用于下载模型）
  - **OpenAI 兼容引擎**：可添加多条（名称、Base URL、API Key、模型、启用开关），比如 `http://localhost:11434/v1` + `qwen2.5:7b`（Ollama）

## 引擎说明

| 引擎 | 接口 | 说明 |
| --- | --- | --- |
| bing | `ttranslatev3` 网页接口 | 免 key，国内可直连（cn.bing.com 优先） |
| google | `translate_a/single?client=gtx` | 免 key，部分网络出口 IP 会被 Google 拦截（HTTP 429），需换节点或走代理 |
| ollama | `POST /api/chat`（本地） | 本地 Ollama 翻译模型；按模型名自动套用 Hy-MT3 / TranslateGemma 官方 prompt；未运行时自动启动 `ollama serve` |
| openai | `POST {baseURL}/chat/completions` | OpenAI 兼容；LM Studio 或云端 API 都走这里 |

某片在某个引擎失败会自动换下一个引擎；全部失败才在该段显示错误。失败的引擎会进入冷却（1 分钟起，连续失败指数退避，最长 10 分钟），期间不再接收分片。

## 推荐本地翻译模型（2026-12）

榜单参考：
- **WMT25**（2025 机器翻译大会）：腾讯 Hunyuan-MT-7B 在 31 个语言方向中拿下 30 项第一
- **Hy-MT3**（腾讯第三代，2026）：官方报告称 30B-A3B 在非思考模式下综合表现超过 Qwen3.8-Max、Kimi-K3.1-Pro、DeepSeek-V4.1-Flash 等旗舰模型；1.8B 轻量版超过讯飞 / 微软 Translator / Qwen-MT-Flash 等商用翻译 API；支持 102 种语言
- **Hugging Face** translation 分类下载 / 点赞前列：Hy-MT3 系列（30B-A3B / 7B / 1.8B）、HY-MT1.5-1.8B、Hunyuan-MT-7B
- **TranslateGemma**（Google，基于 Gemma 3）：4B / 12B / 27B，55 种语言，Ollama 官方库直接可拉

按 8GB 显存（如本机 CMP 40HX）推荐：

| 模型 | 大小 | 说明 | 拉取 |
| --- | --- | --- | --- |
| **Hy-MT3-1.8B**（Q8_0 1.9GB / Q4_K_M 1.3GB） | 最快最轻 | 腾讯第三代翻译模型，102 语种，小模型里综合最强，8GB 显存轻松跑 | `ollama pull hf.co/tencent/Hy-MT3-1.8B-GGUF:Q8_0` |
| **Hy-MT3-7B**（Q4_K_M 5.1GB） | 质量更高 | 同家族 7B，8GB 显存可跑 Q4（30B-A3B 需要 ≥16GB 显存，不推荐本机） | `ollama pull hf.co/tencent/Hy-MT3-7B-GGUF:Q4_K_M` |
| **TranslateGemma 4B / 12B** | 3.3GB / 8.1GB | Google 基于 Gemma 3 的翻译专用模型，55 语种 | `ollama pull translategemma:4b`（或 `:12b`） |
| **qwen2.5:7b**（本机已装） | 4.7GB | 通用模型，能翻译但不如专用模型 | 已安装 |

在设置页的模型下拉框里直接选即可：已装的直接可用，未装的选中后自动下载并显示进度（下载完成后会自动刷新列表）。
`hy-mt*` / `hunyuan-mt*` 和 `translategemma*` 会自动使用官方提示词模板（`src/engines/prompts.js`），其余模型走通用翻译提示词。


## 开发

```sh
node --test          # 32 个测试：切片、引擎解析、并行调度/失败转移、GUI 冒烟、i18n key
npm run bench        # 量化翻译速度：1000/3000/8000 字符 Bing 翻译的耗时与 chars/s
node --check init.js
```

速度基线（Bing 12 并发，2026-12 实测）：约 3000 字符/秒；3000 字符 ~1s，8000 字符 ~2.7s，1000 字符 ~1.2s（受单请求固定延迟主导）。面板里每段翻译完会显示「耗时 · 字/秒」。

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
