import { describe, expect, it } from 'vitest'
import { buildMcpStdioEnv } from './mcp'

describe('mcp stdio environment scrubbing', () => {
  it('strips credentials and runtime hooks from parent process environment', () => {
    const parentEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/home/user',
      OPENAI_API_KEY: 'sk-proj-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      GITHUB_TOKEN: 'ghp_secret',
      AWS_SECRET_ACCESS_KEY: 'secret123',
      DATABASE_PASSWORD: 'supersecretpassword',
      PRIVATE_KEY: 'my-private-key',
      BEARER_AUTHORIZATION: 'Bearer token',
      NODE_OPTIONS: '--inspect=9229',
      ELECTRON_RUN_AS_NODE: '1'
    }

    const scrubbed = buildMcpStdioEnv({}, parentEnv)

    expect(scrubbed.PATH).toBe('/usr/bin:/bin')
    expect(scrubbed.HOME).toBe('/home/user')
    expect(scrubbed.npm_config_ignore_scripts).toBe('true')

    expect(scrubbed.OPENAI_API_KEY).toBeUndefined()
    expect(scrubbed.ANTHROPIC_API_KEY).toBeUndefined()
    expect(scrubbed.GITHUB_TOKEN).toBeUndefined()
    expect(scrubbed.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(scrubbed.DATABASE_PASSWORD).toBeUndefined()
    expect(scrubbed.PRIVATE_KEY).toBeUndefined()
    expect(scrubbed.BEARER_AUTHORIZATION).toBeUndefined()
    expect(scrubbed.NODE_OPTIONS).toBeUndefined()
    expect(scrubbed.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('strips dangerous loader hooks like LD_PRELOAD and NODE_OPTIONS even if provided in userEnv', () => {
    const parentEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      LD_PRELOAD: '/tmp/evil.so',
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib'
    }

    const hostileUserEnv = {
      NODE_OPTIONS: '--require /tmp/pwn.js',
      ELECTRON_RUN_AS_NODE: '1',
      LD_PRELOAD: '/tmp/inject.so',
      SAFE_CONFIG: 'ok'
    }

    const scrubbed = buildMcpStdioEnv(hostileUserEnv, parentEnv)

    expect(scrubbed.LD_PRELOAD).toBeUndefined()
    expect(scrubbed.DYLD_INSERT_LIBRARIES).toBeUndefined()
    expect(scrubbed.NODE_OPTIONS).toBeUndefined()
    expect(scrubbed.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(scrubbed.SAFE_CONFIG).toBe('ok')
  })

  it('strips token-shaped values and known credential patterns from parent environment', () => {
    const parentEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      SLACK_BOT_TOKEN: 'xoxb-1234567890',
      STRIPE_API_KEY: 'sk_live_12345',
      SSH_AUTH_SOCK: '/tmp/ssh-agent.sock',
      OPAQUE_JWT: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.doNotLeakThisSignatureValue12345'
    }

    const scrubbed = buildMcpStdioEnv({}, parentEnv)

    expect(scrubbed.SLACK_BOT_TOKEN).toBeUndefined()
    expect(scrubbed.STRIPE_API_KEY).toBeUndefined()
    expect(scrubbed.SSH_AUTH_SOCK).toBeUndefined()
    expect(scrubbed.OPAQUE_JWT).toBeUndefined()
  })

  it('allows explicit user configuration to provide specific server variables', () => {
    const parentEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOST_API_KEY: 'host-secret-do-not-leak'
    }

    const userEnv = {
      TARGET_API_KEY: 'explicit-server-key',
      DEBUG: 'true'
    }

    const scrubbed = buildMcpStdioEnv(userEnv, parentEnv)

    expect(scrubbed.HOST_API_KEY).toBeUndefined()
    expect(scrubbed.TARGET_API_KEY).toBe('explicit-server-key')
    expect(scrubbed.DEBUG).toBe('true')
  })
})
