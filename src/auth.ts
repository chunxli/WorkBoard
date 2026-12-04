import NextAuth from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "@/lib/prisma";
import { authMode, isAllowedEntraUser } from "@/lib/auth-mode";

const baseAdapter = PrismaAdapter(prisma as never);
const adapter: typeof baseAdapter = {
  ...baseAdapter,
  linkAccount(account) {
    // Strip Entra OAuth tokens before persisting Account rows (WorkBoard only uses session state).
    const minimized = {
      ...account,
      access_token: undefined,
      refresh_token: undefined,
      id_token: undefined,
      session_state: undefined,
    };
    return baseAdapter.linkAccount!(minimized as never);
  },
};

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Our generated Prisma client (custom output path, Prisma 7 driver-adapter architecture) is
  // structurally identical to `@prisma/client`'s `PrismaClient` but nominally a different type,
  // and `@prisma/client` itself has no generated output here (no default `PrismaClient` export).
  adapter,
  trustHost:
    authMode === "local" ||
    Boolean(process.env.AUTH_URL?.trim()) ||
    process.env.WORKBOARD_TRUST_PROXY === "true",

  providers: authMode === "entra"
    ? [
        MicrosoftEntraID({
          clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID!,
          clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET!,
          ...(process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER?.trim()
            ? { issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER.trim() }
            : {}),
        }),
      ]
    : [],
  callbacks: {
    signIn({ user, profile }) {
      if (authMode !== "entra") return true;
      return isAllowedEntraUser({
        issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
        allowedUsersRaw: process.env.WORKBOARD_ALLOWED_ENTRA_USERS,
        email: user?.email,
        profile: (profile ?? null) as Record<string, unknown> | null,
      });
    },
    session({ session, user }) {
      session.user.id = user.id;
      return session;
    },
  },
});
