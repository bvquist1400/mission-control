import { CraftPage } from "@/components/craft/CraftPage";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) { return <CraftPage view={(await searchParams).view} />; }
