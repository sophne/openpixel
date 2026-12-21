/* Account emails: verification, password reset. With SMTP_URL they go out over SMTP; without it (self-hosting,
   development) the link is written to the server log so the operator can pass it on by hand. Tests catch them. */
import { createTransport } from 'nodemailer';
import type { Config } from './config';
import type { Logger } from './log';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  /** The link the email is about, kept apart so the log driver and tests can find it. */
  link: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export function createMailer(config: Config, log: Logger): Mailer {
  if (!config.mail.smtpUrl) {
    return {
      async send(mail) {
        // Self-hosting without email: the operator reads the link from the log. Never on the hosted service
        // (config refuses OPENPIXEL_HOSTED without SMTP_URL).
        log.warn('email not sent (no SMTP_URL); pass this link on by hand', { to: mail.to, subject: mail.subject, link: mail.link });
      },
    };
  }
  const transport = createTransport(config.mail.smtpUrl);
  return {
    async send(mail) {
      await transport.sendMail({ from: config.mail.from, to: mail.to, subject: mail.subject, text: mail.text });
    },
  };
}

/** Collects mails in memory (tests). */
export class MemoryMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  lastTo(address: string): Mail | undefined {
    return [...this.sent].reverse().find((m) => m.to === address);
  }
}
