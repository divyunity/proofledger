import { NextResponse } from "next/server";
import { resolveEmailProviderConfig } from "@/lib/comms/email-outbox";
import { isDemoRoleSwitchAllowed } from "@/lib/config/env";
import { isPostgresConfigured } from "@/lib/db/postgres-client";
import {
  getAppRuntimeContext,
  getPublicEnvironmentSummary,
  jsonError,
} from "@/lib/http/api-helpers";

export async function GET() {
  try {
    const { repo, storage, databaseBackend } = await getAppRuntimeContext();
    const demoUsers = await repo.listDemoUsers();
    const envSummary = getPublicEnvironmentSummary();
    const emailCfg = resolveEmailProviderConfig();

    return NextResponse.json({
      status: "ok",
      database: databaseBackend,
      postgresConfigured: isPostgresConfigured(),
      storageBackend: storage.backend,
      openAiConfigured: Boolean(process.env.OPENAI_API_KEY?.trim()),
      emailConfigured: emailCfg.configured,
      emailProvider: emailCfg.provider,
      demoModeAllowed: isDemoRoleSwitchAllowed(),
      demoUsersCount: demoUsers.length,
      ...envSummary,
    });
  } catch (err) {
    return jsonError(err);
  }
}
