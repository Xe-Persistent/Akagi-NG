import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ResourceStatus } from '@akagi-ng/shared/desktop';

import { getProjectRoot } from '../shared/paths.js';

/** Checks that the model files the app needs are present next to the executable. */
export class ResourceValidator {
  constructor(private projectRoot: string) {}

  public async validate(): Promise<ResourceStatus> {
    return { models: await this.checkModels(join(this.projectRoot, 'models')) };
  }

  private async checkModels(dirPath: string): Promise<boolean> {
    try {
      const files = await readdir(dirPath);
      return files.some((f) => f.endsWith('.safetensors'));
    } catch {
      return false;
    }
  }
}

export const resourceValidator = new ResourceValidator(getProjectRoot());
