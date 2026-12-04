CREATE TABLE "WorkSessionSlot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "slotKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "resultsRoot" TEXT NOT NULL,
    "folderName" TEXT NOT NULL,
    "agent" TEXT,
    "model" TEXT,
    "fallbackModel" TEXT,
    "contextTier" TEXT,
    "reasoningEffort" TEXT,
    "permissionMode" TEXT NOT NULL DEFAULT 'default',
    "outputFormat" TEXT NOT NULL DEFAULT 'text',
    "timeoutSeconds" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkSessionSlot_workId_fkey" FOREIGN KEY ("workId") REFERENCES "Work" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkSessionSlot_position_range" CHECK ("position" >= 0 AND "position" < 5),
    CONSTRAINT "WorkSessionSlot_engine_allowed" CHECK ("engine" IN ('CLI', 'CASEIQ'))
);

CREATE UNIQUE INDEX "WorkSessionSlot_sessionId_key" ON "WorkSessionSlot"("sessionId");
CREATE UNIQUE INDEX "WorkSessionSlot_workId_slotKey_key" ON "WorkSessionSlot"("workId", "slotKey");
CREATE UNIQUE INDEX "WorkSessionSlot_workId_position_key" ON "WorkSessionSlot"("workId", "position");
CREATE UNIQUE INDEX "WorkSessionSlot_workId_folderName_key" ON "WorkSessionSlot"("workId", "folderName");
CREATE INDEX "WorkSessionSlot_workId_position_idx" ON "WorkSessionSlot"("workId", "position");
