/** Minimal shape of the local qrcode-terminal renderer used by channel plugins. */
declare module 'qrcode-terminal' {
  export function generate(text: string, options?: { small?: boolean }): void
  const qrcode: { generate: typeof generate }
  export default qrcode
}
