import { z } from "zod";

const Hex32Schema = z
  .string()
  .trim()
  .refine((v) => /^(?:0x)?[0-9a-fA-F]{64}$/.test(v), "must be 32 bytes (64 hex chars)");

export const VexiEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(4300),
    HOST: z.string().trim().min(1).default("0.0.0.0"),
    DATABASE_URL: z.string().trim().optional().default(""),
    VEXI_DB_PATH: z.string().trim().min(1).default("./data/vexi.sqlite"),
    VEXI_PHONE_PEPPER: Hex32Schema,
    VEXI_WEBHOOK_SECRET: z.string().trim().optional().default(""),
    BSC_TESTNET_RPC_URL: z
      .string()
      .trim()
      .url()
      .default("https://bsc-testnet-dataseed.bnbchain.org"),
    BSC_TESTNET_PRIVATE_KEY: z.string().trim().optional().default(""),
    VEXI_VAULT_ADDRESS: z.string().trim().optional().default(""),
    AT_USERNAME: z.string().trim().optional().default(""),
    AT_API_KEY: z.string().trim().optional().default(""),
    AT_SENDER_ID: z.string().trim().optional().default(""),
    AI_API_KEY: z.string().trim().optional().default(""),
    AI_BASE_URL: z.string().trim().url().default("https://api.openai.com/v1"),
    AI_MODEL: z.string().trim().min(1).default("gpt-4o-mini"),
    TX_QUEUE_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(500),
    TX_STUCK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(30_000),
    RENDER_EXTERNAL_URL: z.string().trim().optional().default(""),
    VEXI_KEEPALIVE_URL: z.string().trim().optional().default(""),
    VEXI_KEEPALIVE_INTERVAL_MS: z.coerce
      .number()
      .int()
      .min(10_000)
      .max(840_000)
      .default(600_000),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.VEXI_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["VEXI_WEBHOOK_SECRET"],
        message: "VEXI_WEBHOOK_SECRET is required when NODE_ENV=production.",
      });
    }
    if (env.DATABASE_URL && !/^postgres(?:ql)?:\/\//i.test(env.DATABASE_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "DATABASE_URL must start with postgres:// or postgresql://.",
      });
    }
  });

export type VexiConfig = z.infer<typeof VexiEnvSchema>;

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): VexiConfig {
  const parsed = VexiEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid Vexi configuration: ${details}`);
  }
  return parsed.data;
}
