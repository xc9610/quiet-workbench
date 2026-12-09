import type { App } from "obsidian";

export interface CalendarSecretStore {
  getPassword(sourceId: string): Promise<string>;
  setPassword(sourceId: string, password: string): Promise<void>;
  deletePassword(sourceId: string): Promise<void>;
  isSupported(): boolean;
}

interface ObsidianSecretStorageLike {
  getSecret?(id: string): string | null | Promise<string | null>;
  setSecret?(id: string, secret: string): void | Promise<void>;
  deleteSecret?(id: string): void | Promise<void>;
}

const SECRET_PREFIX = "asterism-caldav-pw-";

export function calendarSecretKey(sourceId: string): string {
  return `${SECRET_PREFIX}${sourceId}`;
}

/**
 * Wraps Obsidian 1.8+ native `app.secretStorage` so CalDAV passwords stay strictly
 * in the device keychain and are never written into synced `data.json`.
 */
export class ObsidianCalendarSecretStore implements CalendarSecretStore {
  private readonly memoryFallback = new Map<string, string>();

  constructor(private readonly app: App) {}

  private resolveStorage(): ObsidianSecretStorageLike | undefined {
    const storage = (this.app as unknown as { secretStorage?: ObsidianSecretStorageLike }).secretStorage;
    if (storage && typeof storage.getSecret === "function" && typeof storage.setSecret === "function") {
      return storage;
    }
    return undefined;
  }

  isSupported(): boolean {
    return Boolean(this.resolveStorage());
  }

  async getPassword(sourceId: string): Promise<string> {
    const key = calendarSecretKey(sourceId);
    const storage = this.resolveStorage();
    if (!storage?.getSecret) return this.memoryFallback.get(key) ?? "";
    const value = await storage.getSecret(key);
    return typeof value === "string" ? value : "";
  }

  async setPassword(sourceId: string, password: string): Promise<void> {
    const key = calendarSecretKey(sourceId);
    const storage = this.resolveStorage();
    if (!storage?.setSecret) {
      if (password) this.memoryFallback.set(key, password);
      else this.memoryFallback.delete(key);
      return;
    }
    if (!password) {
      await this.deletePassword(sourceId);
      return;
    }
    await storage.setSecret(key, password);
  }

  async deletePassword(sourceId: string): Promise<void> {
    const key = calendarSecretKey(sourceId);
    const storage = this.resolveStorage();
    if (!storage) {
      this.memoryFallback.delete(key);
      return;
    }
    if (typeof storage.deleteSecret === "function") {
      await storage.deleteSecret(key);
    } else if (typeof storage.setSecret === "function") {
      await storage.setSecret(key, "");
    }
  }
}

export class MemoryCalendarSecretStore implements CalendarSecretStore {
  private readonly map = new Map<string, string>();

  isSupported(): boolean {
    return true;
  }

  async getPassword(sourceId: string): Promise<string> {
    return this.map.get(calendarSecretKey(sourceId)) ?? "";
  }

  async setPassword(sourceId: string, password: string): Promise<void> {
    if (!password) this.map.delete(calendarSecretKey(sourceId));
    else this.map.set(calendarSecretKey(sourceId), password);
  }

  async deletePassword(sourceId: string): Promise<void> {
    this.map.delete(calendarSecretKey(sourceId));
  }
}
