import type { RequestHandler } from 'express';
import { Resend } from 'resend';
import { AgentApiError, type AgentDatabase } from './agentTypes';
import { buildBranchSchedules } from './branchScheduleMail';
import type { SafePortalUser } from './portalAuth';

type Schedule = {
  email: string;
  tutorName: string;
  shifts: {
    date: string; startTime: string; endTime: string; branchName: string;
    workTypeText?: string; workType?: string; adminNote?: string; tutorNote?: string;
  }[];
};

function escapeHtml(text: string) {
  return String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function renderSchedule(sender: string, startDate: string, endDate: string, item: Schedule) {
  const { tutorName, email, shifts } = item;
  // Build HTML Table for tutor's shifts
  const rowsHtml = shifts.map((s) => `
    <tr style="border-bottom: 1px solid #e5e7eb;">
      <td style="padding: 10px 12px; font-weight: bold; color: #111827;">${escapeHtml(s.date)}</td>
      <td style="padding: 10px 12px; font-family: monospace; color: #047857; font-weight: bold;">${escapeHtml(s.startTime)} - ${escapeHtml(s.endTime)}</td>
      <td style="padding: 10px 12px; font-weight: bold; color: #1d4ed8;">${escapeHtml(s.branchName)}</td>
      <td style="padding: 10px 12px; font-weight: bold; color: #6b21a8;">${escapeHtml(s.workTypeText || s.workType)}</td>
      <td style="padding: 10px 12px; color: #4b5563; font-size: 13px;">${escapeHtml(s.adminNote || s.tutorNote || '--')}</td>
    </tr>
  `).join('');

  const htmlContent = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
      <div style="background-color: #2563eb; padding: 20px 24px; color: #ffffff;">
        <h2 style="margin: 0; font-size: 20px; font-weight: 800;">iCanCode 導師排班通知</h2>
        <p style="margin: 6px 0 0 0; font-size: 14px; opacity: 0.9;">發送日期範圍：${escapeHtml(startDate)} 至 ${escapeHtml(endDate)}</p>
      </div>

      <div style="padding: 24px;">
        <p style="font-size: 16px; color: #1f2937; margin-top: 0;">親愛的 <strong>${escapeHtml(tutorName)}</strong> 導師，你好：</p>
        <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">以下為你在 <strong>${escapeHtml(startDate)} 至 ${escapeHtml(endDate)}</strong> 期間經 Master / Admin 審核批准的個人班表：</p>

        <table style="width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 14px; text-align: left; background-color: #f9fafb; border-radius: 8px; overflow: hidden;">
          <thead>
            <tr style="background-color: #f3f4f6; color: #374151;">
              <th style="padding: 10px 12px;">日期</th>
              <th style="padding: 10px 12px;">時間</th>
              <th style="padding: 10px 12px;">分校</th>
              <th style="padding: 10px 12px;">工作項目</th>
              <th style="padding: 10px 12px;">備註</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div style="background-color: #eff6ff; border-left: 4px solid #2563eb; padding: 12px 16px; border-radius: 4px; margin-top: 20px;">
          <p style="margin: 0; font-size: 13px; color: #1e40af;">💡 如對班表有任何疑問或需調整，請儘快聯絡管理員 (Master / Admin)。</p>
        </div>

        <hr style="border: none; border-top: 1px solid #f3f4f6; margin: 24px 0;" />
        <p style="font-size: 12px; color: #9ca3af; margin: 0; text-align: center;">此郵件由 iCanCode 排班系統自動發送，請勿直接回覆。</p>
      </div>
    </div>
  `;

  return {
    from: sender,
    to: [email],
    subject: `[iCanCode 排班通知] ${tutorName} 導師個人班表 (${startDate} ~ ${endDate})`.replace(/[\r\n]/g, ' '),
    html: htmlContent,
  };
}

type MailClient = Pick<Resend, 'batch' | 'emails'>;
const unconfirmed = '未能確認郵件發送結果。請先核對寄件紀錄，再決定是否重送。';

export function createScheduleMailHandler(
  db: AgentDatabase,
  serverKey: () => string | undefined,
  createMailer: (key: string) => MailClient = key => new Resend(key),
): RequestHandler {
  return async (req, res) => {
    const user: SafePortalUser | undefined = res.locals.scheduleUser;
    if (user?.role !== 'admin' && user?.role !== 'master') {
      res.status(403).json({ error: '請用管理員帳戶登入。' });
      return;
    }
    try {
      const isMaster = user.role === 'master';
      const { startDate, endDate, schedules } = isMaster
        ? req.body ?? {}
        : await buildBranchSchedules(db, user, req.body);
      if (!Array.isArray(schedules) || !schedules.length) {
        res.status(400).json({ error: '沒有可發送的導師班表，請重新整理頁面。' });
        return;
      }
      const key = (isMaster && req.body.customResendApiKey) || serverKey();
      if (!key) {
        res.status(503).json({ error: '請聯絡總校設定寄件服務。' });
        return;
      }
      const sender = (isMaster && req.body.fromEmail) || 'iCanCode 排班系統 <system@portal.icancode.app>';
      const mailer = createMailer(key);
      const details: { tutorName: string; email: string; success: boolean; error?: string }[] = [];
      if (!isMaster) {
        // One provider request, with a separate envelope and schedule for each tutor.
        const messages = schedules.map(item => renderSchedule(sender, startDate, endDate, item));
        const result = await mailer.batch.send(messages, { batchValidation: 'strict' });
        const accepted = result.data?.data;
        if (result.error || !Array.isArray(accepted) || accepted.length !== messages.length ||
            !accepted.every(item => typeof item?.id === 'string' && item.id.trim()) ||
            new Set(accepted.map(item => item.id)).size !== messages.length) {
          res.status(502).json({ error: unconfirmed });
          return;
        }
        for (const { tutorName, email } of schedules) details.push({ tutorName, email, success: true });
      } else {
        // Preserve Master overrides and per-recipient results.
        for (const item of schedules) {
          const { tutorName, email, shifts } = item;
          const detail = { tutorName, email: email || '未提供', success: false };
          if (!email?.includes('@')) {
            details.push({ ...detail, error: '導師未設定有效 Email' });
          } else if (!shifts?.length) {
            details.push({ ...detail, error: '該日期範圍內無批准的排班' });
          } else {
            try {
              const result = await mailer.emails.send(renderSchedule(sender, startDate, endDate, item));
              details.push(!result.error && result.data?.id
                ? { ...detail, success: true }
                : { ...detail, error: unconfirmed });
            } catch {
              details.push({ ...detail, error: unconfirmed });
            }
          }
        }
      }
      const sentCount = details.filter(item => item.success).length;
      res.json({ success: true, sentCount, failedCount: details.length - sentCount, details });
    } catch (error) {
      if (error instanceof AgentApiError) {
        res.status(error.status).json({ error: error.message, code: error.code });
      } else {
        res.status(502).json({ error: unconfirmed });
      }
    }
  };
}
