import { Plugin } from "@opencode/plugin"
import { ThinkingTranslate } from "./rpc.js"
import { translateText } from "./translate.js"

export default Plugin.define({
  id: "thinking-translate",
  async setup(ctx) {
    await ctx.rpc.register(ThinkingTranslate, {
      async translate(value, context) {
        try {
          return await translateText(value ?? {}, context.signal)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return context.error("failed", message, { message })
        }
      },
    })
  },
})
