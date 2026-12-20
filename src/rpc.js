import { Rpc } from "@opencode/plugin/rpc"

const model = (required = true) => ({
  type: "object",
  properties: {
    name: { type: "string" },
    installed: { type: "boolean" },
    sizeHint: { type: "string" },
    note: { type: "string" },
  },
  required: required ? ["name", "installed"] : ["name"],
  additionalProperties: false,
})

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
          elapsedMs: { type: "number" },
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
    listModels: {
      input: {
        type: "object",
        properties: {
          baseURL: { type: "string" },
          autoStart: { type: "boolean" },
          proxy: { type: "string" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ready: { type: "boolean" },
          models: { type: "array", items: model() },
        },
        required: ["models"],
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
    pullModel: {
      input: {
        type: "object",
        properties: {
          baseURL: { type: "string" },
          model: { type: "string" },
          autoStart: { type: "boolean" },
          proxy: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          started: { type: "boolean" },
        },
        required: ["started"],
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
    pullStatus: {
      input: {
        type: "object",
        properties: {
          model: { type: "string" },
        },
        required: ["model"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string" },
          message: { type: "string" },
          progress: { type: "number" },
          total: { type: "number" },
        },
        required: ["status"],
        additionalProperties: false,
      },
      errors: {},
    },
  },
  events: {},
})
