-- 0019_custom_ai_providers.sql — dynamic AI providers (custom base URL/model), preserve existing keys

ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS name TEXT;
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'builtin';
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS protocol TEXT NOT NULL DEFAULT 'openai_compatible';
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS base_url TEXT;
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS auth_type TEXT NOT NULL DEFAULT 'bearer';
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS extra_headers_encrypted TEXT;
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 100;
ALTER TABLE ai_provider_configs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_provider_configs_provider_check'
  ) THEN
    ALTER TABLE ai_provider_configs DROP CONSTRAINT ai_provider_configs_provider_check;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_settings_default_provider_check'
  ) THEN
    ALTER TABLE ai_settings DROP CONSTRAINT ai_settings_default_provider_check;
  END IF;
END $$;

-- seed/update built-in providers (preserve existing key/model/enabled)
INSERT INTO ai_provider_configs (provider, name, kind, protocol, base_url, auth_type, model, enabled, priority)
VALUES
  ('grok', 'Grok (xAI) / Groq', 'builtin', 'openai_compatible', 'https://api.x.ai/v1', 'bearer', 'grok-3-mini', true, 10),
  ('openai', 'OpenAI', 'builtin', 'openai_compatible', 'https://api.openai.com/v1', 'bearer', 'gpt-4o-mini', true, 20),
  ('claude', 'Claude (Anthropic)', 'builtin', 'anthropic', 'https://api.anthropic.com', 'x-api-key', 'claude-3-5-haiku-latest', true, 30),
  ('deepseek', 'DeepSeek', 'builtin', 'openai_compatible', 'https://api.deepseek.com', 'bearer', 'deepseek-chat', true, 40)
ON CONFLICT (provider) DO UPDATE SET
  name = COALESCE(ai_provider_configs.name, EXCLUDED.name),
  kind = COALESCE(ai_provider_configs.kind, EXCLUDED.kind),
  protocol = COALESCE(ai_provider_configs.protocol, EXCLUDED.protocol),
  base_url = COALESCE(ai_provider_configs.base_url, EXCLUDED.base_url),
  auth_type = COALESCE(ai_provider_configs.auth_type, EXCLUDED.auth_type),
  model = COALESCE(ai_provider_configs.model, EXCLUDED.model),
  priority = CASE WHEN ai_provider_configs.priority = 100 THEN EXCLUDED.priority ELSE ai_provider_configs.priority END;

-- normalize any null names/protocols for existing rows
UPDATE ai_provider_configs SET name = provider WHERE name IS NULL OR btrim(name) = '';
UPDATE ai_provider_configs SET protocol = 'openai_compatible' WHERE protocol IS NULL OR btrim(protocol) = '';
UPDATE ai_provider_configs SET auth_type = 'bearer' WHERE auth_type IS NULL OR btrim(auth_type) = '';

-- allow dynamic default provider id (text, no FK on purpose for resilience)
ALTER TABLE ai_settings ALTER COLUMN default_provider TYPE TEXT USING default_provider::text;
