import { redirect } from "next/navigation";
import { auth } from "~/server/auth";
import { type Metadata } from "next";
import { can, SCOPE } from "~/lib/scopes";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    noarchive: true,
    nosnippet: true,
  },
};

export default async function AdminLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = await auth();

  if (!can(session?.user, SCOPE.USERPERMISSIONS_EDIT)) {
    redirect("/");
  }

  return children;
}
