import { addInboxMessage } from "./store";
import type { CaseState, InboxMessage } from "./types";

function clientEmail(kase: CaseState): string {
  return (kase.client_submission?.contact_email as string) || "safeguarding@wise.example";
}

function inviteBody(kase: CaseState, portalLink: string): string {
  return (
    `Hello,\n\n` +
    `Barclays Corporate Banking has opened a financial institutions KYB review for ${kase.company_name}.\n\n` +
    `Requested product: ${kase.service_requested}.\n` +
    `Use case: ${kase.use_case}.\n\n` +
    `Please submit preliminary onboarding details here:\n${portalLink}\n\n` +
    `You authorise automated background checks to speed up the review. Data is handled confidentially ` +
    `and Barclays may contact you for more information. This is a simulated client inbox email for the demo.`
  );
}

export async function sendInviteForCase(kase: CaseState, baseUrl: string): Promise<InboxMessage> {
  const portalLink = `${baseUrl.replace(/\/$/, "")}/portal/${kase.portal_token}`;
  return addInboxMessage({
    case_id: kase.id,
    to: clientEmail(kase),
    subject: `KYB intake request for ${kase.company_name}`,
    body: inviteBody(kase, portalLink),
    portal_link: portalLink,
  });
}
