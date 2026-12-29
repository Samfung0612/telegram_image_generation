// Optional runtime secrets not required for baseline deployment.
// All required bindings, vars, and required secrets are generated into
// worker-configuration.d.ts via `npm run types`.
declare global {
  interface Env {
    LLM_API_KEY?: string;
    TG_GATEWAY_TOKEN?: string;
  }
}

export {};
