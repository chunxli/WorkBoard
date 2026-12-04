import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@/generated/prisma/client";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";

// Reuse a single PrismaClient across hot reloads in dev to avoid exhausting connections.
const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaSqliteAclSecured?: boolean;
};

const databaseUrl = process.env.DATABASE_URL ?? "file:./dev.db";
const adapter = new PrismaBetterSqlite3({ url: databaseUrl });

function secureWindowsSqliteFilesOnce(rawUrl: string): void {
  if (process.platform !== "win32" || process.env.NODE_ENV === "test" || globalForPrisma.prismaSqliteAclSecured) {
    return;
  }
  globalForPrisma.prismaSqliteAclSecured = true;
  if (!rawUrl.toLowerCase().startsWith("file:")) return;
  const filePart = rawUrl.slice("file:".length).split("?")[0]?.trim();
  if (!filePart || filePart === ":memory:") return;
  const dbPath = path.isAbsolute(filePart)
    ? path.resolve(/* turbopackIgnore: true */ filePart)
    : path.resolve(/* turbopackIgnore: true */ process.cwd(), filePart);

  const whoami = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
  const icacls = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  const sidResult = spawnSync(whoami, ["/user", "/fo", "csv", "/nh"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5_000,
  });
  const sid = sidResult.stdout?.trim().match(/,"?(S-1-[0-9-]+)"?\s*$/m)?.[1];
  if (!sid) return;

  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (!existsSync(/* turbopackIgnore: true */ candidate)) continue;
      if (lstatSync(/* turbopackIgnore: true */ candidate).isSymbolicLink()) continue;
      spawnSync(
        icacls,
        [candidate, "/inheritance:r", "/grant:r", "*S-1-5-18:F", `*${sid}:F`, "/c"],
        { encoding: "utf8", windowsHide: true, timeout: 5_000 },
      );
    } catch {
      // Best-effort runtime file ACL hardening.
    }
  }
}

export const prisma = globalForPrisma.prisma ?? new PrismaClient({ adapter });
secureWindowsSqliteFilesOnce(databaseUrl);

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
