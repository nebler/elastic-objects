/// <reference types="@cloudflare/vitest-plugin/types" />
declare namespace Cloudflare {
  interface Env {
    TICKETS: DurableObjectNamespace;
    REGISTER: DurableObjectNamespace;
    SLOW: DurableObjectNamespace;
    LOCKED: DurableObjectNamespace;
  }
}
