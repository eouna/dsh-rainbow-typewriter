/**
 * Host half of the rainbow-typewriter bundle.
 *
 * The Host half runs inside the DSH Node process. The Client half in
 * `client.js` runs inside the Web GUI. A bundle may ship either half alone.
 *
 * Rules of thumb:
 * - Register every resource inside `apply` through `ctx.effect(...)` or
 *   `ctx.on(...)` and return its cleanup, so unloading the plugin removes it.
 * - Declare the Host services you read in `export const inject = [...]`.
 * - Export `Config` (a schemastery schema) when the patch row carries
 *   `config:`; DSH validates that config before activation.
 */

/** Host services this plugin needs, e.g. `['tools']` or `['agent']`. */
// export const inject = []

/**
 * @param {import('cordis').Context} ctx
 * @param {Record<string, unknown>} config - the row's `config:` object.
 */
export function apply(ctx, config) {
  // Registration points for a Host half:
  //
  //   ctx.effect(() => ctx.tools.register({ ... }), 'rainbow-typewriter: tool')
  //   ctx.on('agent/created', ({ agent }) => { ... })
  //   ctx.provide('typewriter', new TypewriterService(ctx))
  //
  // Keep `apply` free of side effects outside these helpers.
  void ctx
  void config
}
