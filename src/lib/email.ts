import { Resend } from "resend";
import { env } from "@/lib/env";


type InvitationArgs = { to: string; token: string };

let client: Resend | null = null;
let resolved = false;

function getClient(): Resend | null {
  if (resolved) return client;
  resolved = true;
  const key = process.env.RESEND_API_KEY;
  client = key ? new Resend(key) : null;
  return client;
}

async function send(args: {
  to: string;
  subject: string;
  devLabel: string;
  buildUrl: () => string;
  html: (url: string) => string;
}): Promise<{ sent: boolean }> {
  const resend = getClient();

  if (!resend) {
    if (process.env.NODE_ENV === "development") {
      console.log(`[DEV ${args.devLabel}] ${args.to}\n${args.buildUrl()}`);
    }
    if (process.env.NODE_ENV === "production") {
      console.error("[email] RESEND_API_KEY missing — invitation email NOT sent");
    }
    return { sent: false };
  }

  const url = args.buildUrl();

  const { error } = await resend.emails.send({
    from: env.EMAIL_FROM,
    to: args.to,
    subject: args.subject,
    html: args.html(url),
  });

  if (error) {
    throw new Error(`Failed to send email: ${error.message}`);
  }

  return { sent: true };
}

export async function sendInvitation({ to, token }: InvitationArgs): Promise<{ sent: boolean }> {
  return send({
    to,
    devLabel: "INVITATION",
    subject: "You've been invited to a collection on Adored",
    buildUrl: () => `${env.AUTH_URL}/invitations/${token}`,
    html: invitationHtml,
  });
}

function invitationHtml(url: string): string {
  return `
    <p>You've been invited to share a collection on Adored.</p>
    <p><a href="${url}">Open your invitation</a></p>
    <p>If you weren't expecting this, you can ignore this email.</p>
  `;
}
