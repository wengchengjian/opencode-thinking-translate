import { Plugin } from "@opencode/plugin"
import { ThinkingTranslate } from "./rpc.js"
import { translateText } from "./translate.js"
import { listOllamaModels, pullOllamaModel, pullStatus } from "./models.js"
import { warmupBing } from "./engines/bing.js"

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export default Plugin.define({
  id: "thinking-translate",
  async setup(ctx) {
    // 插件加载时后台预热 Bing 会话（直连），首次翻译不用再等抓 token
    void warmupBing()
    await ctx.rpc.register(ThinkingTranslate, {
      async translate(value, context) {
        try {
          return await translateText(value ?? {}, context.signal)
        } catch (error) {
          return context.error("failed", messageOf(error), { message: messageOf(error) })
        }
      },
      async listModels(value, context) {
        try {
          return await listOllamaModels(value ?? {}, context.signal)
        } catch (error) {
          return context.error("failed", messageOf(error), { message: messageOf(error) })
        }
      },
      async pullModel(value, context) {
        try {
          return await pullOllamaModel(value ?? {})
        } catch (error) {
          return context.error("failed", messageOf(error), { message: messageOf(error) })
        }
      },
      async pullStatus(value, context) {
        return pullStatus(value ?? {})
      },
    })
  },
})
