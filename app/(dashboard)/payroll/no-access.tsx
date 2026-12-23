import { Lock } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";

/** For a school admin while the Director keeps pay to themselves and the Accountant. */
export function NoPayAccess() {
  return (
    <>
      <PageHeader title="Payroll" />
      <EmptyState icon={<Lock className="size-5" />} title="Pay is private" body="Only the Director and the Accountant see salaries. The Director can let school admins see them in Payroll settings." />
    </>
  );
}
