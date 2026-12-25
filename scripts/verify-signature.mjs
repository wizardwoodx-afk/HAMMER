/**
 * Authenticode publisher verification for a built Windows artifact.
 *
 * The build can produce an unsigned installer (no certificate in the
 * environment) and that is useful for development. A *release*, however, must
 * be signed, and a signature is only evidence if the signer is checked: this
 * script reads the signature Windows itself reports, fails on any invalid or
 * mismatched hash, and fails on a valid signature from the wrong publisher.
 *
 * Nothing here creates a signature. Without a certificate the script reports
 * `unsigned` and exits 0 unless `--require-signed` is given.
 *
 * Usage:
 *   node scripts/verify-signature.mjs <file.exe> [--require-signed]
 *                                       [--publisher <name>] [--json]
 */
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Status values from `Get-AuthenticodeSignature` that mean "not usable". */
const BAD_STATUS = new Set([
  'NotSigned',
  'HashMismatch',
  'NotTrusted',
  'NotSupportedFileFormat',
  'UnknownError'
])

const STATUS_BY_CODE = {
  0: 'Valid',
  1: 'UnknownError',
  2: 'NotSigned',
  3: 'HashMismatch',
  4: 'NotTrusted',
  5: 'NotSupportedFileFormat',
  6: 'Incompatible'
}

function normalizeSignatureStatus(signature) {
  if (!signature || typeof signature.status !== 'number') return signature
  return { ...signature, status: STATUS_BY_CODE[signature.status] ?? 'UnknownError' }
}

export function evaluateSignature(signature, options = {}) {
  signature = normalizeSignatureStatus(signature)
  const requireSigned = Boolean(options.requireSigned)
  const publisher = options.publisher ?? null
  const errors = []

  if (!signature || signature.status === 'NotSigned') {
    if (requireSigned) errors.push('artifact is not signed; a release must be signed')
    return { ok: errors.length === 0, signed: false, errors, signature }
  }

  if (!signature.signer) {
    // A signature status without a signer certificate is malformed evidence,
    // not an unsigned file: treat it as a failed verification.
    return {
      ok: false,
      signed: true,
      errors: [`signature has no signer certificate (status ${signature.status})`],
      signature
    }
  }

  if (BAD_STATUS.has(signature.status)) {
    errors.push(`signature is not valid: ${signature.status}${signature.statusMessage ? ` (${signature.statusMessage})` : ''}`)
  } else if (signature.status !== 'Valid') {
    errors.push(`unexpected signature status: ${signature.status}`)
  }

  if (publisher && signature.signer && !signature.signer.toLowerCase().includes(publisher.toLowerCase())) {
    errors.push(`signer "${signature.signer}" does not match publisher "${publisher}"`)
  }

  return { ok: errors.length === 0, signed: true, errors, signature }
}

function scriptFor(filePath) {
  const literal = filePath.replace(/'/g, "''")
  return `$s = Get-AuthenticodeSignature -LiteralPath '${literal}'; ` +
    `[pscustomobject]@{ status = [string]$s.Status; statusMessage = $s.StatusMessage; ` +
    `signer = $s.SignerCertificate.Subject; thumbprint = $s.SignerCertificate.Thumbprint; ` +
    `notAfter = if ($s.SignerCertificate) { $s.SignerCertificate.NotAfter.ToString('o') } else { $null }; ` +
    `timestampSigner = if ($s.TimeStamperCertificate) { $s.TimeStamperCertificate.Subject } else { $null } ` +
    `} | ConvertTo-Json -Compress`
}

export function readSignature(filePath) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', scriptFor(filePath)],
    { encoding: 'utf8', windowsHide: true }
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Get-AuthenticodeSignature failed: ${(result.stderr || result.stdout || '').trim()}`)
  }
  const raw = (result.stdout || '').trim()
  if (!raw) return { status: 'UnknownError', signer: null }
  const parsed = JSON.parse(raw)
  const normalized = normalizeSignatureStatus(parsed)
  return {
    status: normalized.status,
    statusMessage: parsed.statusMessage ?? null,
    signer: parsed.signer ?? null,
    thumbprint: parsed.thumbprint ?? null,
    notAfter: parsed.notAfter ?? null,
    timestampSigner: parsed.timestampSigner ?? null
  }
}

function main(argv) {
  const file = argv.find((arg) => !arg.startsWith('--'))
  const valueAfter = (flag) => argv[argv.indexOf(flag) + 1]
  const options = {
    requireSigned: argv.includes('--require-signed'),
    publisher: valueAfter('--publisher') ?? null
  }

  if (!file) {
    console.error('usage: node scripts/verify-signature.mjs <file.exe> [--require-signed] [--publisher <name>] [--json]')
    process.exitCode = 1
    return
  }

  const path = resolve(file)
  if (!existsSync(path)) {
    console.error(`file not found: ${path}`)
    process.exitCode = 1
    return
  }

  let signature
  try {
    signature = readSignature(path)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
    return
  }

  const verdict = evaluateSignature(signature, options)
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ file: path, ...verdict }, null, 2))
  } else {
    console.log(`file      ${path}`)
    console.log(`status    ${signature.status}`)
    if (signature.signer) console.log(`signer    ${signature.signer}`)
    if (signature.thumbprint) console.log(`thumbprint ${signature.thumbprint}`)
    if (signature.timestampSigner) console.log(`timestamp ${signature.timestampSigner}`)
    for (const error of verdict.errors) console.log(`error     ${error}`)
    console.log(verdict.ok ? (verdict.signed ? 'verify    PASS' : 'verify    UNSIGNED') : 'verify    FAIL')
  }
  if (!verdict.ok) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}

export { ROOT }