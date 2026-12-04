"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, LoaderCircle, RefreshCw, Square, Terminal, Trash2 } from "lucide-react";
import { z } from "zod";
import {
  CASEIQ_AUTHENTICATION_COMMAND,
  caseIqAuthenticationStatusSchema,
  type CaseIqAuthenticationStatus,
  type CaseIqCredentialManagerCleanup,
} from "@/lib/caseiq-options";
import { copyCodeText } from "@/components/CopyableCodeBlock";
import CaseIqAccessBanner from "@/components/CaseIqAccessBanner";
import CaseIqSignInProgress, { isCaseIqSignInCalloutVisible } from "@/components/CaseIqSignInProgress";

export { isCaseIqSignInCalloutVisible };

export function formatCredentialKilobytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function useCaseIqAuthentication(workId: string, runId: string | null, enabled: boolean, automaticEnabled = false) {
  const router = useRouter();
  const [status, setStatus] = useState<CaseIqAuthenticationStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [trustWorkFolder, setTrustWorkFolder] = useState(true);
  const [commandCopied, setCommandCopied] = useState(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [cleaningCredentials, setCleaningCredentials] = useState(false);
  const [credentialNotice, setCredentialNotice] = useState<CaseIqCredentialManagerCleanup | null>(null);
  const [stoppingRuns, setStoppingRuns] = useState(false);
  const openingRef = useRef(false);
  const stoppingRef = useRef(false);
  const pendingStopSignInRef = useRef(false);
  const checkingRef = useRef(false);
  const cleaningRef = useRef(false);
  const copiedWorkRef = useRef<string | null>(null);
  const requestVersion = useRef(0);
  const request = useRef<{ runId: string; requestId: string; trustWorkFolder: boolean; automatic?: boolean } | null>(null);
  const automaticAttempts = useRef(new Set<string>());
  const trustPreference = useRef<{ workId: string; value: boolean } | null>(null);
  const lastReserved = useRef(false);
  const scope = useRef(`${workId}:${runId}`);
  const endpoint = `/api/works/${encodeURIComponent(workId)}/caseiq/auth`;

  const apply = useCallback((value: CaseIqAuthenticationStatus) => {
    setStatus(value);
    if (value.operation?.reserved || value.authenticationVerified) {
      pendingStopSignInRef.current = false;
    }
    if (!value.stoppingRuns && (value.available || value.operation?.reserved || value.authenticationVerified)) {
      setStoppingRuns(false);
    }
    if (value.operation?.reserved && value.operation.trustWorkFolder !== undefined &&
        (!value.sessionId || value.operation.sessionId === value.sessionId)) {
      setTrustWorkFolder(value.operation.trustWorkFolder);
    }
    if (request.current && value.operation?.id === request.current.requestId) {
      setUncertain(false);
      if (!value.operation.reserved) request.current = null;
    }
    if (lastReserved.current && !value.operation?.reserved) router.refresh();
    lastReserved.current = value.operation?.reserved ?? false;
  }, [router]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || !runId || openingRef.current || stoppingRef.current) return false;
    const currentScope = `${workId}:${runId}`;
    const version = ++requestVersion.current;
    try {
      const response = await fetch(`${endpoint}?runId=${encodeURIComponent(runId)}`, { cache: "no-store", signal });
      const body: unknown = await response.json();
      if (!response.ok) {
        const failure = z.object({ error: z.string() }).safeParse(body);
        throw new Error(failure.success ? failure.data.error : "The CaseIQ authentication state could not be checked.");
      }
      const parsed = caseIqAuthenticationStatusSchema.safeParse(body);
      if (!parsed.success) throw new Error("CaseIQ returned an invalid authentication state.");
      if (signal?.aborted || scope.current !== currentScope || requestVersion.current !== version) return false;
      apply(parsed.data); setError(null);
      return true;
    } catch (reason) {
      if (!signal?.aborted && scope.current === currentScope && requestVersion.current === version) throw reason;
      return false;
    }
  }, [apply, enabled, endpoint, runId, workId]);

  useEffect(() => {
    const controller = new AbortController();
    const sameWork = scope.current.startsWith(`${workId}:`);
    scope.current = `${workId}:${runId}`;
    requestVersion.current++;
    checkingRef.current = false; openingRef.current = false; stoppingRef.current = false; cleaningRef.current = false;
    request.current = null;
    if (!sameWork) pendingStopSignInRef.current = false;
    automaticAttempts.current.clear();
    lastReserved.current = false;
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      setStatus(null); setError(null); setUncertain(false);
      setCheckedAt(null); setChecking(false); setOpening(false);
      if (!sameWork) setStoppingRuns(false);
      if (copiedWorkRef.current !== workId) {
        copiedWorkRef.current = null;
        setCommandCopied(false);
      }
      setClipboardError(null);
      setCleaningCredentials(false); setCredentialNotice(null);
      if (trustPreference.current?.workId !== workId) trustPreference.current = null;
      setTrustWorkFolder(trustPreference.current?.value ?? true);
      await refresh(controller.signal);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Authentication state could not be checked.");
    });
    const invalidateRequests = () => { requestVersion.current++; };
    return () => { controller.abort(); invalidateRequests(); };
  }, [refresh, runId, workId]);

  useEffect(() => {
    if (!enabled || !runId) return;
    const controller = new AbortController();
    let checking = false;
    const check = async () => {
      if (checking || checkingRef.current || openingRef.current || stoppingRef.current || document.hidden || controller.signal.aborted) return;
      checking = true;
      try { await refresh(controller.signal); }
      catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Authentication state could not be checked.");
      } finally { checking = false; }
    };
    const timer = setInterval(() => void check(), 5000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort(); clearInterval(timer);
      window.removeEventListener("focus", check); document.removeEventListener("visibilitychange", check);
    };
  }, [enabled, refresh, runId]);

  const copyCommand = useCallback(async () => {
    const currentScope = `${workId}:${runId}`;
    try {
      await copyCodeText(CASEIQ_AUTHENTICATION_COMMAND, navigator.clipboard);
      if (scope.current === currentScope) {
        copiedWorkRef.current = workId;
        setCommandCopied(true);
        setClipboardError(null);
      }
    } catch (reason) {
      if (scope.current === currentScope) {
        copiedWorkRef.current = null;
        setCommandCopied(false);
        setClipboardError(reason instanceof Error ? reason.message : "The authentication command could not be copied.");
      }
    }
  }, [runId, workId]);

  const start = useCallback(async (automatic = false) => {
    if (!enabled || !runId || openingRef.current || checkingRef.current || uncertain || status?.operation?.reserved) {
      throw new Error("Wait for the current authentication request to be confirmed before opening another window.");
    }
    if (error) throw new Error("Refresh the CaseIQ authentication state before opening another window.");
    if (!status?.available) throw new Error(status?.blockedReason ?? "Check the CaseIQ authentication state before signing in.");
    if (automatic && (!status.automaticSignIn || status.automaticSignIn.attempted)) {
      throw new Error("No unhandled native SupportIQ sign-in requirement is available.");
    }
    const currentScope = `${workId}:${runId}`;
    if (scope.current !== currentScope) throw new Error("Wait for this Run's authentication state to finish loading.");
    const version = ++requestVersion.current;
    openingRef.current = true; setOpening(true); setError(null);
    request.current ??= {
      runId, requestId: automatic && status.automaticSignIn ? status.automaticSignIn.requestId : crypto.randomUUID(),
      trustWorkFolder, ...(automatic ? { automatic: true } : {}),
    };
    const pendingRequest = request.current;
    let dispatched = false;
    try {
      await copyCommand();
      if (scope.current !== currentScope || requestVersion.current !== version) {
        throw new Error("The selected CaseIQ Run changed before authentication was requested.");
      }
      dispatched = true;
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pendingRequest),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const failure = z.object({ error: z.string() }).safeParse(body);
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          dispatched = false; request.current = null;
        }
        throw new Error(failure.success ? failure.data.error : "The authentication window request failed.");
      }
      const parsed = caseIqAuthenticationStatusSchema.safeParse(body);
      if (!parsed.success || parsed.data.operation?.id !== pendingRequest.requestId) {
        throw new Error("Authentication window acceptance is unconfirmed. It may already be open.");
      }
      if (scope.current === currentScope && requestVersion.current === version) apply(parsed.data);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Authentication window acceptance is unconfirmed.";
      if (scope.current === currentScope && requestVersion.current === version) { setError(message); setUncertain(dispatched); }
      throw new Error(message);
    } finally {
      if (scope.current === currentScope && requestVersion.current === version) { openingRef.current = false; setOpening(false); }
    }
  }, [enabled, runId, uncertain, status, error, workId, trustWorkFolder, copyCommand, endpoint, apply]);

  const stopAndStart = useCallback(async () => {
    if (!enabled || !runId || openingRef.current || stoppingRef.current || checkingRef.current || uncertain || status?.operation?.reserved) {
      throw new Error("Wait for the current authentication request to be confirmed before opening another window.");
    }
    if (error) throw new Error("Refresh the CaseIQ authentication state before stopping and signing in.");
    if (!status?.canStopRunsToSignIn && !status?.available) {
      throw new Error(status?.blockedReason ?? "Check the CaseIQ authentication state before signing in.");
    }
    if (status.available) {
      await start(false);
      return;
    }
    const currentScope = `${workId}:${runId}`;
    if (scope.current !== currentScope) throw new Error("Wait for this Run's authentication state to finish loading.");
    const version = ++requestVersion.current;
    stoppingRef.current = true;
    setStoppingRuns(true);
    setError(null);
    request.current ??= { runId, requestId: crypto.randomUUID(), trustWorkFolder };
    const pendingRequest = request.current;
    let dispatched = false;
    try {
      await copyCommand();
      if (scope.current !== currentScope || requestVersion.current !== version) {
        throw new Error("The selected CaseIQ Run changed before authentication was requested.");
      }
      dispatched = true;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "stop-and-sign-in",
          runId: pendingRequest.runId,
          requestId: pendingRequest.requestId,
          trustWorkFolder: pendingRequest.trustWorkFolder,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const failure = z.object({ error: z.string() }).safeParse(body);
        if (response.status >= 400 && response.status < 500 && response.status !== 408) {
          dispatched = false;
          request.current = null;
        }
        throw new Error(failure.success ? failure.data.error : "Could not stop the current Run for SupportIQ sign-in.");
      }
      const parsed = caseIqAuthenticationStatusSchema.safeParse(body);
      if (!parsed.success) {
        throw new Error("CaseIQ returned an invalid stop-and-sign-in response.");
      }
      if (parsed.data.stoppingRuns && !parsed.data.operation?.reserved) {
        if (scope.current === currentScope && requestVersion.current === version) {
          request.current = null;
          pendingStopSignInRef.current = true;
          apply(parsed.data);
          router.refresh();
        }
        return;
      }
      if (parsed.data.operation?.id !== pendingRequest.requestId) {
        throw new Error("Authentication window acceptance is unconfirmed. It may already be open.");
      }
      if (scope.current === currentScope && requestVersion.current === version) {
        pendingStopSignInRef.current = false;
        setStoppingRuns(false);
        apply(parsed.data);
        router.refresh();
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not stop the current Run for SupportIQ sign-in.";
      if (scope.current === currentScope && requestVersion.current === version) {
        setStoppingRuns(false);
        setError(message);
        setUncertain(dispatched);
      }
      throw new Error(message);
    } finally {
      if (scope.current === currentScope && requestVersion.current === version) {
        stoppingRef.current = false;
      }
    }
  }, [enabled, runId, uncertain, status, error, start, workId, trustWorkFolder, copyCommand, endpoint, apply, router]);

  const reportError = useCallback((reason: unknown) => {
    if (scope.current === `${workId}:${runId}`) setError(reason instanceof Error ? reason.message : "The authentication action failed.");
  }, [runId, workId]);

  useEffect(() => {
    if (pendingStopSignInRef.current && enabled && runId) {
      if (status?.authenticationVerified || status?.operation?.reserved) {
        pendingStopSignInRef.current = false;
        return;
      }
      if (status?.available && !openingRef.current && !stoppingRef.current && !checkingRef.current &&
          !opening && !uncertain && !error) {
        let cancelled = false;
        void Promise.resolve().then(async () => {
          if (cancelled || openingRef.current || stoppingRef.current) return;
          pendingStopSignInRef.current = false;
          setStoppingRuns(false);
          try { await start(false); } catch (reason) { reportError(reason); }
        });
        return () => { cancelled = true; };
      }
    }
    const requirement = status?.automaticSignIn;
    if (!requirement || requirement.attempted || !automaticEnabled || !enabled || !runId) return;
    if (!status.available && !status.operation?.reserved) {
      automaticAttempts.current.delete(requirement.requestId);
      return;
    }
    if (!status.available || status.authenticationVerified || status.operation?.reserved || openingRef.current ||
        stoppingRef.current || checkingRef.current || opening || uncertain || error || document.hidden ||
        automaticAttempts.current.has(requirement.requestId)) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled || document.hidden || openingRef.current || stoppingRef.current) return;
      automaticAttempts.current.add(requirement.requestId);
      try { await start(true); } catch (reason) { reportError(reason); }
    });
    return () => { cancelled = true; };
  }, [status, automaticEnabled, enabled, runId, opening, uncertain, error, start, reportError]);
  async function refreshManually() {
    if (checkingRef.current || openingRef.current || stoppingRef.current || cleaningRef.current) return;
    const currentScope = `${workId}:${runId}`;
    checkingRef.current = true; setChecking(true);
    try {
      if (await refresh()) setCheckedAt(new Date().toISOString());
    } catch (reason) { if (scope.current === currentScope) reportError(reason); }
    finally {
      if (scope.current === currentScope) { checkingRef.current = false; setChecking(false); }
    }
  }
  async function cleanCredentials() {
    if (!enabled || !runId || cleaningRef.current || openingRef.current || stoppingRef.current) return;
    const currentScope = `${workId}:${runId}`;
    const version = ++requestVersion.current;
    cleaningRef.current = true;
    setCleaningCredentials(true);
    setError(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId, action: "clean-credentials" }),
      });
      const body: unknown = await response.json();
      if (!response.ok) {
        const failure = z.object({ error: z.string() }).safeParse(body);
        throw new Error(failure.success ? failure.data.error : "Stale MCP credentials could not be cleaned.");
      }
      const parsed = caseIqAuthenticationStatusSchema.safeParse(body);
      if (!parsed.success) throw new Error("CaseIQ returned an invalid credential cleanup response.");
      if (scope.current === currentScope && requestVersion.current === version) {
        apply(parsed.data);
        if (parsed.data.credentialCleanup) setCredentialNotice(parsed.data.credentialCleanup);
      }
    } catch (reason) {
      if (scope.current === currentScope && requestVersion.current === version) reportError(reason);
    } finally {
      if (scope.current === currentScope && requestVersion.current === version) {
        cleaningRef.current = false;
        setCleaningCredentials(false);
      }
    }
  }
  return {
    status, error, opening, stoppingRuns, uncertain, checking, checkedAt, trustWorkFolder,
    setTrustWorkFolder: (value: boolean) => { trustPreference.current = { workId, value }; setTrustWorkFolder(value); },
    commandCopied, clipboardError, copyCommand,
    cleaningCredentials, credentialNotice, cleanCredentials,
    reserved: opening || stoppingRuns || uncertain || Boolean(status?.operation?.reserved),
    refresh, refreshManually, start, stopAndStart, reportError,
  };
}

export function isCaseIqAuthBannerNeeded(
  authentication: ReturnType<typeof useCaseIqAuthentication>,
): boolean {
  const { status, error, opening, stoppingRuns, uncertain, cleaningCredentials, credentialNotice } = authentication;
  if (opening || stoppingRuns || uncertain || cleaningCredentials || Boolean(credentialNotice) || Boolean(error)) {
    return true;
  }
  if (!status) return false;
  if (status.operation?.reserved) return true;
  if (status.operation && ["failed", "unconfirmed"].includes(status.operation.status)) return true;
  if (status.automaticSignIn && !status.automaticSignIn.attempted) return true;
  if (status.connection?.status === "needs-auth") return true;
  if (status.credentialManager?.quotaExceeded) return true;
  if (status.oauthStorage?.mode === "session" && Boolean(status.oauthStorage.reason)) return true;
  return false;
}

export function CaseIqAuthenticationPanel({ authentication }: {
  authentication: ReturnType<typeof useCaseIqAuthentication>;
}) {
  const { status, error, opening, stoppingRuns, uncertain } = authentication;
  const connected = Boolean(status?.authenticationVerified && status?.connection?.status === "connected");
  const pendingAutomatic = Boolean(status?.automaticSignIn && !status.automaticSignIn.attempted);
  const failure = error ?? (status?.operation && ["failed", "unconfirmed"].includes(status.operation.status) &&
    !pendingAutomatic ? status.operation.message : null);
  const credManager = status?.credentialManager;
  const cleanableCount = credManager ? (credManager.reclaimableCopilotCount ?? credManager.staleCopilotCount) : 0;
  const cleanableBytes = credManager ? (credManager.reclaimableCopilotBytes ?? credManager.staleCopilotBytes) : 0;
  const quotaAlert = Boolean(credManager?.quotaExceeded);
  const activeReservation = opening || uncertain || Boolean(status?.operation?.reserved);
  const canStopToSignIn = Boolean((status?.canStopRunsToSignIn || stoppingRuns) && !activeReservation && !connected);
  const stopActionLabel = stoppingRuns
    ? "Stopping Run & opening..."
    : (status?.blockingRunCount ?? 1) > 1
      ? "Stop Runs & sign in to SupportIQ"
      : "Stop Run & sign in to SupportIQ";
  const summary = opening ? "Opening window" : stoppingRuns ? "Stopping Run..."
    : authentication.cleaningCredentials ? "Cleaning credentials..."
    : authentication.checking || !status ? "Checking..."
    : status.operation?.reserved ? connected ? "OAuth checked · Close Terminal"
      : status.operation.phase === "native-started" ? "Waiting for TSE sign-in" : "Preparing Session"
      : quotaAlert ? `Credential Manager full · ${cleanableCount} stale`
      : connected ? `OAuth checked · ${status.connection?.toolCount} tools`
        : status.connection?.status === "needs-auth"
          ? status.automaticSignIn && !status.automaticSignIn.attempted && !status.available
            ? "Sign-in queued" : "Sign-in required"
          : "Not verified";
  const revealKey = opening || stoppingRuns || status?.operation?.reserved ? "signing-in"
      : status?.automaticSignIn && !status.automaticSignIn.attempted ? status.automaticSignIn.requestId : null;
  const settledVerified = connected && !quotaAlert && !opening && !stoppingRuns && !uncertain && !status?.operation?.reserved && !failure;
  return <CaseIqAccessBanner label="SupportIQ sign-in" summary={summary} verified={connected && !quotaAlert}
    busy={opening || stoppingRuns || authentication.cleaningCredentials || authentication.checking || !status && !error} error={failure}
    revealKey={revealKey} autoCollapse={settledVerified}>
    <CaseIqSignInProgress status={status} opening={opening} stoppingRuns={stoppingRuns} uncertain={uncertain} error={failure}
      commandCopied={authentication.commandCopied} clipboardError={authentication.clipboardError} />
    {quotaAlert && credManager && <div role="alert" className="mb-2 space-y-1.5 rounded-md border border-amber-700 bg-amber-950/70 p-2 text-amber-200">
      <p className="font-semibold">
        {credManager.writeFailureDetected
          ? "Windows Credential Manager is full (CredWriteW error 8) — SupportIQ refresh tokens could not be saved."
          : "Windows Credential Manager is near its storage limit — SupportIQ refresh tokens may fail to save."}
      </p>
      <p className="text-neutral-300">
        Without a saved refresh token, later Runs in the same Session will repeatedly reopen Terminal after the short-lived access token expires.
        Current usage: {credManager.totalCount} entries ({formatCredentialKilobytes(credManager.totalBytes)}).
        {cleanableCount > 0
          ? ` ${cleanableCount} older Copilot MCP entries (${formatCredentialKilobytes(cleanableBytes)}) can be safely removed.`
          : " Remove unused generic entries in Windows Credential Manager to free space."}
      </p>
      {cleanableCount > 0 && authentication.cleanCredentials && (
        <button type="button" className="ui-subtle-button" disabled={Boolean(authentication.cleaningCredentials)}
          onClick={() => { void authentication.cleanCredentials?.(); }}>
          <Trash2 size={13} aria-hidden="true" />
          {authentication.cleaningCredentials
            ? "Cleaning stale MCP credentials..."
            : `Clean ${cleanableCount} stale MCP credentials`}
        </button>
      )}
    </div>}
    {!quotaAlert && credManager?.lastAutoCleanup && credManager.lastAutoCleanup.deletedCount > 0 && (
      <p role="status" className="mb-2 text-emerald-400">
        Auto-managed Windows Credential Manager space: freed {credManager.lastAutoCleanup.deletedCount} older Copilot MCP credentials ({formatCredentialKilobytes(credManager.lastAutoCleanup.freedBytes)}; {credManager.totalCount} entries / {formatCredentialKilobytes(credManager.totalBytes)} remaining).
      </p>
    )}
    {authentication.credentialNotice && <p role="status" className="mb-2 text-emerald-400">
      Cleaned {authentication.credentialNotice.deletedCount} stale Copilot MCP credentials ({formatCredentialKilobytes(authentication.credentialNotice.freedBytes)} freed; {authentication.credentialNotice.remainingCount} total entries remaining). Sign in once more when prompted so SupportIQ can persist its refresh token.
    </p>}
    {connected && <p className="mb-2 text-neutral-400">{status?.connection?.toolCount} tools discovered · OAuth checked at {status?.connection?.checkedAt &&
      <time dateTime={status.connection.checkedAt}>{new Date(status.connection.checkedAt).toLocaleString()}</time>}</p>}
    {connected && <p role="status" className="mb-2 text-neutral-400">{status?.operation?.reserved
      ? "SupportIQ was verified. Exit Copilot to release this Work for Follow Up."
      : "The authentication window is closed. This is its last verified state, not an active MCP connection."}</p>}
    {connected && <p className="mb-2 text-neutral-400">Native connectivity and OAuth token presence were checked. This does not verify case access or guarantee a future Run.</p>}
    {status?.connection?.status === "needs-auth" && <p role="alert" className="mb-2 text-amber-300">
      SupportIQ requires authentication. A previous connection or visible tool list is not proof of a usable OAuth sign-in.
    </p>}
    {!connected && status?.connection?.status === "unknown" && <p role="status" className="mb-2 text-neutral-400">
      OAuth sign-in has not been verified. Connection history, tool discovery and closing the window alone are insufficient.
    </p>}
    {status?.oauthStorage?.mode === "shared" && <p role="status" className="mb-2 text-neutral-400">
      Shared OAuth cache prepared for your CaseIQ Works and Sessions on this host with the same SupportIQ configuration.
      Sign in once for this profile; expired or revoked credentials may require sign-in again. Changing the TSE account affects other Sessions in this profile.
      Other CaseIQ MCP OAuth sign-ins also use this cache. History and tool approvals remain separate; this is not sign-in verification.
    </p>}
    {status?.oauthStorage?.mode === "session" && <p role="alert" className="mb-2 text-amber-300">
      Shared OAuth is unavailable ({status.oauthStorage.reason}). The original cache is preserved; sign in for this Session.
    </p>}
    {status?.oauthStorage && <p className="mb-2 text-neutral-400">Existing private caches are not imported. The shared profile may need one initial TSE sign-in.</p>}
    <div className="flex flex-wrap items-center gap-2">
      {canStopToSignIn && (
        <button type="button" className="ui-subtle-button"
          disabled={stoppingRuns || authentication.checking || Boolean(authentication.cleaningCredentials) || Boolean(error)}
          onClick={() => { void authentication.stopAndStart().catch(authentication.reportError); }}>
          {stoppingRuns
            ? <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            : <Square size={12} fill="currentColor" aria-hidden="true" />}
          {stopActionLabel}
        </button>
      )}
      <button type="button" className="ui-subtle-button" disabled={!status?.available || authentication.reserved || authentication.checking || Boolean(error)}
        onClick={() => { void authentication.start().catch(authentication.reportError); }}>
        <Terminal size={13} aria-hidden="true" />{opening ? "Opening authentication window..." : "Sign in to SupportIQ"}
      </button>
      <button type="button" className="ui-subtle-button" onClick={() => { void authentication.copyCommand(); }}>
        <Copy size={13} aria-hidden="true" />{authentication.commandCopied ? "Command copied" : "Copy authentication command"}
      </button>
      <button type="button" className="ui-subtle-button" disabled={authentication.checking}
        onClick={() => { void authentication.refreshManually(); }}>
        <RefreshCw size={13} className={authentication.checking ? "animate-spin" : undefined} aria-hidden="true" />
        {authentication.checking ? "Checking sign-in state..." : "Refresh sign-in state"}
      </button>
      <Link href="/docs/caseiq#supportiq-认证与临时终端" className="text-neutral-400 underline">Sign-in help</Link>
    </div>
    {!status && !error && <p role="status" className="mt-1 text-neutral-400">Checking SupportIQ sign-in state...</p>}
    <p className="mt-1 text-neutral-400">Use this action, not a request to the model. It opens the original CaseIQ session without sending a task Prompt.</p>
    <label className="mt-1 flex items-start gap-2 text-neutral-400">
      <input type="checkbox" aria-label="Trust this Work's exact folder" checked={authentication.trustWorkFolder} disabled={authentication.reserved}
        onChange={(event) => authentication.setTrustWorkFolder(event.target.checked)} />
      <span>Trust this Work&apos;s exact folder in its private CaseIQ session before opening. No parent/global folder trust or Full access is granted.</span>
    </label>
    <p className="mt-1 text-neutral-400">On this visible Work Conversation, a confirmed native SupportIQ sign-in requirement opens its Terminal automatically once the Work is idle. Unknown state alone does not open a window.</p>
    {authentication.commandCopied && <p role="status" className="mt-1 text-neutral-400">The authentication command is on the clipboard; paste it in the native window.</p>}
    {authentication.clipboardError && <p role="alert" className="mt-1 text-red-400">{authentication.clipboardError} You can type {CASEIQ_AUTHENTICATION_COMMAND} manually.</p>}
    <p className="mt-1 text-neutral-400">In the window, run <code>/mcp auth SupportIQ</code>, select your TSE account, then exit Copilot and return here. No automatic window closing or Full access upgrade is granted.</p>
    {status?.operation && !connected && <p role="status" className="mt-1 text-amber-200">{status.operation.message}</p>}
    {status?.blockedReason && !status.operation?.reserved && <p role="status" className="mt-1 text-neutral-400">{status.blockedReason}</p>}
    {uncertain && <p role="status" className="mt-1 text-amber-200">The window may already be open. Refresh its state; do not submit another authentication request.</p>}
    {failure && <p role="alert" className="mt-1 text-red-400">{failure}</p>}
    {authentication.checkedAt && !error && <p role="status" className="mt-1 text-neutral-400">Sign-in state checked at <time dateTime={authentication.checkedAt}>{new Date(authentication.checkedAt).toLocaleString()}</time>. {connected ? "Native MCP connection and tools were verified." : "Native MCP connection is not verified; window exit alone is not authorization."}</p>}
  </CaseIqAccessBanner>;
}

export function CaseIqSignInCallout({ authentication }: {
  authentication: ReturnType<typeof useCaseIqAuthentication>;
}) {
  const connected = authentication.status?.authenticationVerified && authentication.status.connection?.status === "connected";
  const otherWindowOpen = authentication.status?.sessionId && authentication.status.operation?.reserved &&
    authentication.status.operation.sessionId !== authentication.status.sessionId;
  const credManager = authentication.status?.credentialManager;
  const activeReservation = authentication.opening || authentication.uncertain || Boolean(authentication.status?.operation?.reserved);
  const canStopToSignIn = Boolean((authentication.status?.canStopRunsToSignIn || authentication.stoppingRuns) && !activeReservation && !connected);
  const stopActionLabel = authentication.stoppingRuns
    ? "Stopping Run & opening..."
    : (authentication.status?.blockingRunCount ?? 1) > 1
      ? "Stop Runs & sign in to SupportIQ"
      : "Stop Run & sign in to SupportIQ";
  return <CaseIqSignInProgress compact status={authentication.status} opening={authentication.opening}
    stoppingRuns={authentication.stoppingRuns}
    uncertain={authentication.uncertain} error={authentication.error}
    commandCopied={authentication.commandCopied} clipboardError={authentication.clipboardError}
    actions={<>
      {credManager?.quotaExceeded && <p role="alert" className="text-amber-200">
        {credManager.writeFailureDetected
          ? "Windows Credential Manager is full (CredWriteW error 8): clean stale MCP credentials first so your refresh token can be saved."
          : "Windows Credential Manager is near its storage limit: clean stale MCP credentials before signing in."}
      </p>}
      {authentication.credentialNotice && <p role="status" className="text-emerald-400">
        Cleaned {authentication.credentialNotice.deletedCount} stale MCP credentials ({formatCredentialKilobytes(authentication.credentialNotice.freedBytes)} freed).
      </p>}
      {!activeReservation && !authentication.stoppingRuns && !connected && (authentication.status?.available || canStopToSignIn) && (
        <label className="flex items-start gap-2">
          <input type="checkbox" aria-label="Trust this Work's exact folder" checked={authentication.trustWorkFolder}
            onChange={(event) => authentication.setTrustWorkFolder(event.target.checked)} />
          <span>Trust exact Work folder; no Full access.</span>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {credManager?.quotaExceeded && (credManager.reclaimableCopilotCount ?? credManager.staleCopilotCount) > 0 && authentication.cleanCredentials && (
          <button type="button" className="ui-subtle-button" disabled={Boolean(authentication.cleaningCredentials) || authentication.stoppingRuns}
            onClick={() => { void authentication.cleanCredentials?.(); }}>
            <Trash2 size={13} aria-hidden="true" />
            {authentication.cleaningCredentials ? "Cleaning..." : `Clean ${credManager.reclaimableCopilotCount ?? credManager.staleCopilotCount} stale credentials`}
          </button>
        )}
        {canStopToSignIn ? (
          <button type="button" className="ui-primary-button"
            disabled={authentication.stoppingRuns || authentication.checking || Boolean(authentication.cleaningCredentials) || Boolean(authentication.error)}
            onClick={() => { void authentication.stopAndStart().catch(authentication.reportError); }}>
            {authentication.stoppingRuns
              ? <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              : <Square size={12} fill="currentColor" aria-hidden="true" />}
            {stopActionLabel}
          </button>
        ) : !authentication.reserved && !connected && (
          <button type="button" className="ui-primary-button"
            disabled={!authentication.status?.available || authentication.checking || Boolean(authentication.cleaningCredentials) || Boolean(authentication.error)}
            onClick={() => { void authentication.start().catch(authentication.reportError); }}>
            <Terminal size={13} aria-hidden="true" />Sign in to SupportIQ
          </button>
        )}
        {!connected && !otherWindowOpen && <button type="button" className="ui-subtle-button" aria-label="Copy authentication command"
          onClick={() => { void authentication.copyCommand(); }}>
          <Copy size={13} aria-hidden="true" />{authentication.commandCopied ? "Command copied" : "Copy command"}
        </button>}
        <button type="button" className="ui-subtle-button" disabled={authentication.checking || authentication.stoppingRuns} aria-label="Refresh sign-in state"
          onClick={() => { void authentication.refreshManually(); }}>
          <RefreshCw size={13} className={authentication.checking ? "animate-spin motion-reduce:animate-none" : undefined} aria-hidden="true" />
          {authentication.checking ? "Checking..." : "Refresh"}
        </button>
      </div>
    </>} />;
}
