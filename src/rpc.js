import { Rpc } from "@opencode/plugin/rpc"

export const ThinkingTranslate = Rpc.define({
  id: "thinking-translate",
  methods: {
    translate: {
      input: {
        type: "object",
        properties: {
          text: { type: "string" },
          target: { type: "string" },
          proxy: { type: "string" },
          engines: {
            type: "array",
            items: {
              type: "object",
              properties: {
                provider: { type: "string" },
                baseURL: { type: "string" },
                apiKey: { type: "string" },
                model: { type: "string" },
                autoStart: { type: "boolean" },
              },
              required: ["provider"],
              additionalProperties: false,
            },
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          text: { type: "string" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      errors: {
        failed: {
          type: "object",
          properties: {
            message: { type: "string" },
          },
          required: ["message"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {},
})
