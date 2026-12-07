import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

const execFileAsync = promisify(execFile);

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaRuntimeInit?: Promise<void>;
};

const databaseUrl = process.env.DATABASE_URL ?? "file:./dev.db";

function resolveSqliteDbFilePath(rawUrl: string): string | null {
  if (!rawUrl.toLowerCase().startsWith("file:")) return null;
  const filePart = rawUrl.slice("file:".length).split("?")[0]?.trim();
  if (!filePart || filePart === ":memory:") return null;
  return path.isAbsolute(filePart)
    ? path.resolve(/* turbopackIgnore: true */ filePart)
    : path.resolve(/* turbopackIgnore: true */ process.cwd(), filePart);
}

async function secureWindowsSqliteFilesAsync(dbPath: string): Promise<void> {
  if (process.platform !== "win32") return;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const whoami = path.join(system32, "whoami.exe");
  const icacls = path.join(system32, "icacls.exe");
  let sid: string | undefined;
  try {
    const { stdout } = await execFileAsync(whoami, ["/user", "/fo", "csv", "/nh"], {
      cwd: system32,
      encoding: "utf8",
      windowsHide: true,
      timeout: 5_000,
    });
    sid = stdout.trim().match(/,"?(S-1-[0-9-]+)"?\s*$/m)?.[1];
  } catch {
    return;
  }
  if (!sid) return;

  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
    try {
      const info = await lstat(/* turbopackIgnore: true */ candidate).catch(() => null);
      if (!info || info.isSymbolicLink()) continue;
      await execFileAsync(
        icacls,
        [candidate, "/inheritance:r", "/grant:r", "*S-1-5-18:F", `*${sid}:F`, "/c"],
        { cwd: system32, encoding: "utf8", windowsHide: true, timeout: 5_000 },
      );
    } catch {
      // Best-effort runtime file ACL hardening.
    }
  }
}

function initializeSqliteRuntimeOnce(client: PrismaClient, rawUrl: string): void {
  if (process.env.NODE_ENV === "test" || globalForPrisma.prismaRuntimeInit) return;
  const dbPath = resolveSqliteDbFilePath(rawUrl);
  if (!dbPath) return;
  globalForPrisma.prismaRuntimeInit = (async () => {
    try {
      await client.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
      await client.$executeRawUnsafe("PRAGMA synchronous = NORMAL;");
    } catch {
      // Best-effort WAL enablement (e.g. read-only snapshots fall back cleanly).
    }
    await secureWindowsSqliteFilesAsync(dbPath);
  })();
}

function createPrismaClient(): PrismaClient {
  const adapter = new PrismaBetterSqlite3({ url: databaseUrl });
  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();
globalForPrisma.prisma = prisma;
initializeSqliteRuntimeOnce(prisma, databaseUrl);
