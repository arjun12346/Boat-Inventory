const prod = process.env.NODE_ENV === 'production';
const secret = process.env.JWT_SECRET || (prod ? '' : 'dev-only-secret-change-me');
if (!secret || secret.length < 16) throw new Error('JWT_SECRET (min 16 chars) is required in production');

export const config = {
  port: Number(process.env.PORT) || 8080,
  jwtSecret: secret,
  brand: { name: process.env.BRAND_NAME || 'boAt Lifestyle', url: process.env.BRAND_URL || 'https://www.boat-lifestyle.com' },
  anthropicKey: process.env.ANTHROPIC_API_KEY || '',
  model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
  corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  demoAgentKey: process.env.DEMO_AGENT_KEY || 'agt_demo_boat_inventory_manager_key',
  mcpPublicUrl: process.env.MCP_PUBLIC_URL || '',
  seedDemo: process.env.SEED_DEMO !== 'false',
};
