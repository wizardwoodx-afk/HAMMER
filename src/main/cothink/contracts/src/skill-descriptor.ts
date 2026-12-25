/**
 * SkillDescriptor is defined separately so the IPC module can import it
 * without pulling runtime code from the skills package into the renderer.
 */

import { z } from "zod/v3";

export const SkillDescriptorSchema = z
  .object({
    id: z.string().min(1).max(200),
    dirName: z.string().min(1).max(200),
    name: z.string().min(2).max(64),
    description: z.string().min(1).max(1024),
    version: z.string().max(40).nullable(),
    allowedTools: z.array(z.string().min(1).max(100)).max(30),
    source: z.enum(["builtin", "user", "imported"]),
    contentHash: z.string().min(1),
    metadataBytes: z.number().int().nonnegative(),
    bodyBytes: z.number().int().nonnegative(),
    installedAt: z.string().min(1),
    enabled: z.boolean(),
    scripts: z.array(z.string().min(1).max(400)).max(50),
    assetCount: z.number().int().nonnegative(),
    warnings: z.array(z.string().min(1).max(500)).max(20),
  })
  .strict();
export type SkillDescriptor = z.infer<typeof SkillDescriptorSchema>;
