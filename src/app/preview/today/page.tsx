import { Suspense } from "react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { TodayPreviewSection } from "@/components/today-preview/TodayPreviewSection";
import { SampleToday } from "@/components/today-preview/SampleToday";
import { SectionSkeleton } from "@/components/today/sections/SectionSkeleton";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { normalizeTaskScope } from "@/lib/personal-exclusion";
import { isSampleRequest } from "@/lib/today/today-preview";
import { isPhoneUserAgent } from "@/lib/today/today-day";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Today (preview) · Baseline" };

/**
 * The new Today, opt-in (baseline-redesign-v2 Slice A; Brent 12/15, "Yea start
 * slice a … id like to try using the today page tomorrow"). Beside the
 * current board, which stays the default at `/`. Same sign-in, same scope
 * parameter (`?mode`, default work) and the same reads as `/`.
 * `?sample=1` is the labelled sample week (a local fixture; nothing is saved).
 */
export default async function TodayPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string | string[]; sample?: string | string[] }>;
}) {
  const resolved = await searchParams;
  const mode = normalizeTaskScope(Array.isArray(resolved.mode) ? resolved.mode[0] : resolved.mode, "work");
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  // A phone opens on today's list (Slice B, today-phone.png), as the current board does; the client re-checks the width.
  const phoneHint = isPhoneUserAgent((await headers()).get("user-agent"));

  if (isSampleRequest(resolved.sample)) {
    return <SampleToday mode={mode} phoneHint={phoneHint} />;
  }

  return (
    <Suspense fallback={<SectionSkeleton label="weekly board" />}>
      <TodayPreviewSection userId={user.id} mode={mode} phoneHint={phoneHint} />
    </Suspense>
  );
}
