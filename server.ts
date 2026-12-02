import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import { Resend } from "resend";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { createApiRateLimiter, readApiRateLimitConfig } from "./lib/apiRateLimit";
import { decodeAdminNoteAndWorkType, decodeShiftTutorNote } from "./lib/tutorShiftNotes";
import { createAgentRouter } from "./lib/agentApi";
import { createAgentUserAccess } from "./lib/agentUserAccess";
import { createAgentKeyStore } from "./lib/agentKeyStore";
import { createAgentAccessRouter } from "./lib/agentAccessApi";
import { assertAgentIdentityProtected } from "./lib/agentIdentityGuard";
import { createPortalBusiness } from './lib/portalBusiness';
import { createPortalPublicCourse } from './lib/portalPublicCourse';
import { createPortalAuth } from "./lib/portalAuth";
import { createPortalAccounts } from "./lib/portalAccounts";
import { createPortalRouter, portalMasterMiddleware, readPortalCookie } from "./lib/portalApi";

dotenv.config();

const CONFIG_FILE = path.join(process.cwd(), "auto_reminder_config.json");

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || 'https://pocgwmobffznphahkdzi.supabase.co';
const SUPABASE_KEY = process.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_e-SU_cuaA3lpBZdSKBOrjQ_zc-i1gWX';

const supabaseServer = createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY || SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });

interface AutoReminderConfig {
  resendApiKey?: string;
  autoShiftReminder: {
    enabled: boolean;
    day: string; // "0" to "6" (0=Sunday)
    time: string; // "20:00"
    lastSentDate?: string; // "2026-08-10"
  };
  autoSchoolPayrollReminder: {
    enabled: boolean;
    day: string; // "28" or "25"
    time: string; // "20:00"
    lastSentDate?: string; // "2026-08-28"
  };
}

function loadAutoReminderConfig(): AutoReminderConfig {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, "utf-8");
      return JSON.parse(raw);
    }
  } catch (err) {
    console.error("Error loading auto_reminder_config.json:", err);
  }
  return {
    resendApiKey: process.env.RESEND_API_KEY || "",
    autoShiftReminder: {
      enabled: false,
      day: "0",
      time: "20:00",
      lastSentDate: ""
    },
    autoSchoolPayrollReminder: {
      enabled: false,
      day: "28",
      time: "20:00",
      lastSentDate: ""
    }
  };
}

function saveAutoReminderConfig(config: AutoReminderConfig) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), "utf-8");
  } catch (err) {
    console.error("Error saving auto_reminder_config.json:", err);
  }
}

function getHongKongDateTime() {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });

  const parts = formatter.formatToParts(now);
  let year = "", month = "", day = "", hour = "", minute = "";
  for (const p of parts) {
    if (p.type === "year") year = p.value;
    if (p.type === "month") month = p.value;
    if (p.type === "day") day = p.value;
    if (p.type === "hour") hour = p.value;
    if (p.type === "minute") minute = p.value;
  }

  if (hour === "24") hour = "00";

  const hkDate = new Date(`${year}-${month}-${day}T12:00:00+08:00`);
  const jsDayOfWeek = hkDate.getDay(); // 0 = Sun, 1 = Mon ...

  return {
    year,
    month,
    day,
    dateStr: `${year}-${month}-${day}`,
    dayOfWeek: jsDayOfWeek, // 0 = Sun, 1 = Mon ...
    dayOfMonthStr: day, // "01" to "31"
    timeStr: `${hour}:${minute}` // "20:00"
  };
}

function getHongKongDateObject() {
  const hk = getHongKongDateTime();
  return new Date(`${hk.dateStr}T12:00:00+08:00`);
}

async function runAutoShiftReminderJob(apiKey: string) {
  const resend = new Resend(apiKey);
  const sender = "iCanCode 排班系統 <system@portal.icancode.app>";

  const hkNow = getHongKongDateObject();
  const dayOfWeek = hkNow.getDay();
  const daysUntilNextMon = dayOfWeek === 0 ? 1 : (8 - dayOfWeek);

  const nextMon = new Date(hkNow.getTime() + daysUntilNextMon * 86400000);
  const nextSun = new Date(nextMon.getTime() + 6 * 86400000);

  const formatYMD = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const startDate = formatYMD(nextMon);
  const endDate = formatYMD(nextSun);

  // Fetch users & approved shifts from Supabase
  const { data: users } = await supabaseServer.from("users").select("*");
  const { data: shifts } = await supabaseServer
    .from("tutor_shifts")
    .select("*")
    .gte("shift_date", startDate)
    .lte("shift_date", endDate)
    .eq("status", "approved");

  if (!shifts || shifts.length === 0) {
    return { sentCount: 0, failedCount: 0, message: `在 ${startDate} 至 ${endDate} 期間無批准的導師排班` };
  }

  const userMap = new Map<string, any>();
  if (users) {
    users.forEach(u => {
      if (u.id) userMap.set(u.id, u);
      if (u.username) userMap.set(u.username, u);
      if (u.full_name) userMap.set(u.full_name, u);
      if (u.fullName) userMap.set(u.fullName, u);
    });
  }

  // Group by tutor
  const tutorShiftMap = new Map<string, { tutorName: string; email: string; shifts: any[] }>();

  for (const s of shifts) {
    const key = s.tutor_id || s.tutor_name;
    const matchedUser = userMap.get(s.tutor_id) || userMap.get(s.tutor_name);
    const email = matchedUser?.email || (matchedUser?.username?.includes('@') ? matchedUser.username : '');
    const tutorName = matchedUser?.fullName || matchedUser?.full_name || s.tutor_name || '導師';

    if (!tutorShiftMap.has(key)) {
      tutorShiftMap.set(key, { tutorName, email, shifts: [] });
    }

    const adminMetadata = decodeAdminNoteAndWorkType(s.admin_note, s.approved_work_type);
    const tutorMetadata = decodeShiftTutorNote(s.tutor_note);
    const requestedType = tutorMetadata.workTypes?.length === 1 ? tutorMetadata.workTypes[0] : tutorMetadata.workTypes?.length ? 'both' : undefined;
    const workType = adminMetadata.approvedWorkType || s.requested_work_types || requestedType || 'teaching';
    const workTypeText = workType === 'teaching' ? '上課' : workType === 'misc' ? '雜務' : '上課及雜務';

    tutorShiftMap.get(key)!.shifts.push({
      date: s.shift_date,
      startTime: s.approved_start_time || s.available_start_time,
      endTime: s.approved_end_time || s.available_end_time,
      branchName: s.branch_id || '總校',
      workTypeText,
      adminNote: adminMetadata.adminNote || tutorMetadata.note || '--'
    });
  }

  const results = [];
  for (const [key, item] of tutorShiftMap.entries()) {
    const { tutorName, email, shifts } = item;
    if (!email || !email.includes('@')) {
      results.push({ tutorName, email: email || '未提供', success: false, error: '導師未設定有效 Email' });
      continue;
    }

    shifts.sort((a, b) => a.date.localeCompare(b.date));

    const rowsHtml = shifts.map(s => `
      <tr style="border-bottom: 1px solid #e5e7eb;">
        <td style="padding: 10px 12px; font-weight: bold; color: #111827;">${s.date}</td>
        <td style="padding: 10px 12px; font-family: monospace; color: #047857; font-weight: bold;">${s.startTime} - ${s.endTime}</td>
        <td style="padding: 10px 12px; font-weight: bold; color: #1d4ed8;">${s.branchName}</td>
        <td style="padding: 10px 12px; font-weight: bold; color: #6b21a8;">${s.workTypeText}</td>
        <td style="padding: 10px 12px; color: #4b5563; font-size: 13px;">${s.adminNote}</td>
      </tr>
    `).join('');

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="background-color: #2563eb; padding: 20px 24px; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">iCanCode 導師排班自動提醒通知</h2>
          <p style="margin: 6px 0 0 0; font-size: 14px; opacity: 0.9;">發送日期範圍：${startDate} 至 ${endDate}</p>
        </div>
        
        <div style="padding: 24px;">
          <p style="font-size: 16px; color: #1f2937; margin-top: 0;">親愛的 <strong>${tutorName}</strong> 導師，你好：</p>
          <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">這是每週自動發送的個人班表提醒，以下為你在 <strong>${startDate} 至 ${endDate}</strong> 期間經 Master / Admin 審核批准的個人班表：</p>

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
          <p style="font-size: 12px; color: #9ca3af; margin: 0; text-align: center;">此郵件由 iCanCode 自動排班提醒系統發送，請勿直接回覆。</p>
        </div>
      </div>
    `;

    try {
      const sendResult = await resend.emails.send({
        from: sender,
        to: [email],
        subject: `[iCanCode 自動班表提醒] ${tutorName} 導師個人班表 (${startDate} ~ ${endDate})`,
        html: htmlContent
      });

      if (sendResult.error) {
        results.push({ tutorName, email, success: false, error: sendResult.error.message || JSON.stringify(sendResult.error) });
      } else {
        results.push({ tutorName, email, success: true });
      }
    } catch (err: any) {
      results.push({ tutorName, email, success: false, error: err.message || '發送異常' });
    }
  }

  const sentCount = results.filter(r => r.success).length;
  const failedCount = results.filter(r => !r.success).length;
  return { sentCount, failedCount, details: results };
}

function renderPayrollTableHeaderHtml() {
  return `
    <thead>
      <tr style="background-color: #f3f4f6; color: #374151; font-weight: bold; font-size: 12px;">
        <th style="padding: 10px 8px; border-bottom: 2px solid #e5e7eb; white-space: nowrap;">日期</th>
        <th style="padding: 10px 8px; border-bottom: 2px solid #e5e7eb;">課程名稱</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; white-space: nowrap;">身份</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; white-space: nowrap;">時數</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; background-color: #ecfdf5; color: #065f46; white-space: nowrap;">基本時薪</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; background-color: #f0f9ff; color: #075985; white-space: nowrap;">補貼細節</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; background-color: #fffbeb; color: #92400e; white-space: nowrap;">補貼原因</th>
        <th style="padding: 10px 8px; text-align: center; border-bottom: 2px solid #e5e7eb; white-space: nowrap;">簽到狀態</th>
        <th style="padding: 10px 8px; text-align: right; border-bottom: 2px solid #e5e7eb; white-space: nowrap;">此堂應發薪酬</th>
      </tr>
    </thead>
  `;
}

function renderPayrollSessionRowHtml(s: any) {
  let baseRateHtml = `<span style="font-weight: 700; color: #065f46;">$${s.rate || 0}/h</span>`;
  if (s.isTiered && s.rateTiersText) {
    baseRateHtml += `<div style="font-size: 10px; color: #047857; font-weight: normal; margin-top: 2px;">(分段: ${s.rateTiersText})</div>`;
  }

  const subParts: string[] = [];
  if (s.hourSubsidy && Number(s.hourSubsidy) > 0) {
    subParts.push(`時數 +${s.hourSubsidy}h`);
  }
  if (s.rateSubsidy && Number(s.rateSubsidy) > 0) {
    subParts.push(`時薪調至 $${s.rateSubsidy}/h`);
  }
  if (s.extraSubsidy && Number(s.extraSubsidy) > 0) {
    subParts.push(`金額 +$${s.extraSubsidy}`);
  }

  let subsidyDetailsHtml = `<span style="color: #9ca3af; font-size: 11px;">無</span>`;
  if (subParts.length > 0) {
    subsidyDetailsHtml = `<span style="color: #0369a1; background-color: #e0f2fe; border: 1px solid #bae6fd; padding: 2px 6px; border-radius: 4px; font-weight: 700; font-size: 11px; display: inline-block;">${subParts.join(' | ')}</span>`;
  }

  const reasonText = (s.subsidyReason || s.subsidy_reason || '').trim();
  let subsidyReasonHtml = `<span style="color: #9ca3af; font-size: 11px;">無</span>`;
  if (reasonText) {
    subsidyReasonHtml = `<span style="color: #854d0e; background-color: #fefce8; border: 1px solid #fef08a; padding: 2px 6px; border-radius: 4px; font-weight: 700; font-size: 11px; display: inline-block;">${reasonText}</span>`;
  }

  return `
    <tr style="border-bottom: 1px solid #e5e7eb;">
      <td style="padding: 10px 8px; font-weight: bold; color: #111827; white-space: nowrap;">${s.sessionDate}</td>
      <td style="padding: 10px 8px; color: #1e40af; font-weight: bold;">${s.courseName}</td>
      <td style="padding: 10px 8px; font-weight: bold; color: #6b21a8; text-align: center; white-space: nowrap;">${s.roleText}</td>
      <td style="padding: 10px 8px; font-family: monospace; color: #047857; text-align: center; white-space: nowrap;">${s.timeSlot || ''}<br/><span style="font-weight: bold; font-size: 11px; color: #374151;">(${s.hours}h)</span></td>
      <td style="padding: 10px 8px; text-align: center; white-space: nowrap;">${baseRateHtml}</td>
      <td style="padding: 10px 8px; text-align: center;">${subsidyDetailsHtml}</td>
      <td style="padding: 10px 8px; text-align: center;">${subsidyReasonHtml}</td>
      <td style="padding: 10px 8px; text-align: center; white-space: nowrap;">
        ${s.isCheckedIn 
          ? '<span style="color: #059669; background-color: #ecfdf5; border: 1px solid #a7f3d0; padding: 2px 7px; border-radius: 4px; font-weight: bold; font-size: 11px; display: inline-block;">已簽到</span>' 
          : '<span style="color: #d97706; background-color: #fffbe3; border: 1px solid #fde68a; padding: 2px 7px; border-radius: 4px; font-weight: bold; font-size: 11px; display: inline-block;">未簽到</span>'
        }
      </td>
      <td style="padding: 10px 8px; text-align: right; font-weight: 800; color: #059669; font-size: 14px; white-space: nowrap;">$${s.calculatedPay}</td>
    </tr>
  `;
}

async function runAutoSchoolPayrollJob(apiKey: string) {
  const resend = new Resend(apiKey);
  const sender = "iCanCode 到校課程管理系統 <system@portal.icancode.app>";

  const hkNow = getHongKongDateObject();
  const y = hkNow.getFullYear();
  const m = String(hkNow.getMonth() + 1).padStart(2, '0');
  const monthStr = `${y}-${m}`;

  // Fetch users & sessions from Supabase
  const { data: users } = await supabaseServer.from("users").select("*");
  const { data: sessions } = await supabaseServer
    .from("school_course_sessions")
    .select("*")
    .like("session_date", `${monthStr}%`);

  if (!sessions || sessions.length === 0) {
    return { sentCount: 0, failedCount: 0, message: `在 ${monthStr} 月份無到校課程堂數紀錄` };
  }

  const userMap = new Map<string, any>();
  if (users) {
    users.forEach(u => {
      if (u.id) userMap.set(u.id, u);
      if (u.username) userMap.set(u.username, u);
      if (u.full_name) userMap.set(u.full_name, u);
      if (u.fullName) userMap.set(u.fullName, u);
    });
  }

  function calculateTutorPayment(
    baseDuration: number,
    rate: number,
    hourSubsidy: number,
    rateSubsidy: number,
    extraSubsidy: number,
    mealBreakDuration: number = 0,
    rateTiers?: any[]
  ) {
    const finalHours = Math.max(0, (baseDuration || 1.0) - (mealBreakDuration || 0));
    let baseRate = rate || 0;
    if (rateTiers && Array.isArray(rateTiers) && rateTiers.length > 0) {
      for (const tier of rateTiers) {
        if (tier.min_hours !== undefined && finalHours >= tier.min_hours) {
          if (tier.rate !== undefined) baseRate = tier.rate;
        }
      }
    }
    const effectiveHourlyRate = baseRate + (rateSubsidy || 0);
    const hourlyPay = finalHours * effectiveHourlyRate;
    const totalHourSubsidy = finalHours * (hourSubsidy || 0);
    const total = Math.round(hourlyPay + totalHourSubsidy + (extraSubsidy || 0));
    return { finalHours, baseRate, effectiveHourlyRate, total };
  }

  const tutorPayrollMap = new Map<string, { tutorName: string; email: string; sessions: any[]; totalPay: number; totalHours: number; checkedInCount: number }>();

  for (const session of sessions) {
    if (session.main_tutor_id) {
      const mainTutor = userMap.get(session.main_tutor_id);
      if (mainTutor) {
        const key = mainTutor.id;
        const email = mainTutor.email || (mainTutor.username?.includes('@') ? mainTutor.username : '');
        const tutorName = mainTutor.fullName || mainTutor.full_name || mainTutor.username || '導師';

        if (!tutorPayrollMap.has(key)) {
          tutorPayrollMap.set(key, { tutorName, email, sessions: [], totalPay: 0, totalHours: 0, checkedInCount: 0 });
        }

        const calc = calculateTutorPayment(
          session.base_duration,
          session.main_tutor_rate || 0,
          session.main_tutor_hour_subsidy || 0,
          session.main_tutor_rate_subsidy || 0,
          session.main_tutor_extra_subsidy || 0,
          session.meal_break_duration || 0,
          session.main_tutor_rate_tiers
        );

        const item = tutorPayrollMap.get(key)!;
        item.totalPay += calc.total;
        item.totalHours += calc.finalHours;
        if (session.is_checked_in) item.checkedInCount += 1;

        item.sessions.push({
          sessionDate: session.session_date,
          courseName: session.course_name,
          roleText: '主教',
          timeSlot: `${session.start_time} - ${session.end_time}`,
          hours: Number(calc.finalHours.toFixed(1)),
          rate: session.main_tutor_rate || 0,
          hourSubsidy: session.main_tutor_hour_subsidy || 0,
          rateSubsidy: session.main_tutor_rate_subsidy || 0,
          extraSubsidy: session.main_tutor_extra_subsidy || 0,
          subsidyReason: session.main_tutor_subsidy_reason || '',
          isTiered: !!(session.main_tutor_rate_tiers && session.main_tutor_rate_tiers.length > 0),
          rateTiersText: (session.main_tutor_rate_tiers && session.main_tutor_rate_tiers.length > 0) ? session.main_tutor_rate_tiers.map((t: any) => `${t.hours || t.min_hours}h@$${t.rate}`).join(' + ') : '',
          isCheckedIn: !!session.is_checked_in,
          calculatedPay: calc.total
        });
      }
    }

    let asstList: any[] = [];
    if (session.assistant_tutors) {
      if (typeof session.assistant_tutors === 'string') {
        try { asstList = JSON.parse(session.assistant_tutors); } catch (e) {}
      } else if (Array.isArray(session.assistant_tutors)) {
        asstList = session.assistant_tutors;
      }
    } else if (session.assistant_tutor_id) {
      asstList = [{
        tutor_id: session.assistant_tutor_id,
        rate: session.assistant_tutor_rate || 0,
        hour_subsidy: session.assistant_tutor_hour_subsidy || 0,
        rate_subsidy: session.assistant_tutor_rate_subsidy || 0,
        extra_subsidy: session.assistant_tutor_extra_subsidy || 0,
        rate_tiers: session.assistant_tutor_rate_tiers
      }];
    }

    for (const a of asstList) {
      if (a.tutor_id) {
        const asstTutor = userMap.get(a.tutor_id);
        if (asstTutor) {
          const key = asstTutor.id;
          const email = asstTutor.email || (asstTutor.username?.includes('@') ? asstTutor.username : '');
          const tutorName = asstTutor.fullName || asstTutor.full_name || asstTutor.username || '導師';

          if (!tutorPayrollMap.has(key)) {
            tutorPayrollMap.set(key, { tutorName, email, sessions: [], totalPay: 0, totalHours: 0, checkedInCount: 0 });
          }

          const calc = calculateTutorPayment(
            session.base_duration,
            a.rate || session.assistant_tutor_rate || 0,
            a.hour_subsidy || session.assistant_tutor_hour_subsidy || 0,
            a.rate_subsidy || session.assistant_tutor_rate_subsidy || 0,
            a.extra_subsidy || session.assistant_tutor_extra_subsidy || 0,
            session.meal_break_duration || 0,
            a.rate_tiers || session.assistant_tutor_rate_tiers
          );

          const item = tutorPayrollMap.get(key)!;
          item.totalPay += calc.total;
          item.totalHours += calc.finalHours;
          if (session.is_checked_in) item.checkedInCount += 1;

          item.sessions.push({
            sessionDate: session.session_date,
            courseName: session.course_name,
            roleText: '助教',
            timeSlot: `${session.start_time} - ${session.end_time}`,
            hours: Number(calc.finalHours.toFixed(1)),
            rate: a.rate || session.assistant_tutor_rate || 0,
            hourSubsidy: a.hour_subsidy || session.assistant_tutor_hour_subsidy || 0,
            rateSubsidy: a.rate_subsidy || session.assistant_tutor_rate_subsidy || 0,
            extraSubsidy: a.extra_subsidy || session.assistant_tutor_extra_subsidy || 0,
            subsidyReason: a.subsidy_reason || session.assistant_tutor_subsidy_reason || '',
            isTiered: !!(a.rate_tiers || session.assistant_tutor_rate_tiers),
            rateTiersText: (a.rate_tiers || session.assistant_tutor_rate_tiers) ? (a.rate_tiers || session.assistant_tutor_rate_tiers).map((t: any) => `${t.hours || t.min_hours}h@$${t.rate}`).join(' + ') : '',
            isCheckedIn: !!session.is_checked_in,
            calculatedPay: calc.total
          });
        }
      }
    }
  }

  const results = [];
  for (const [key, item] of tutorPayrollMap.entries()) {
    const { tutorName, email, sessions: tSessions, totalPay, totalHours, checkedInCount } = item;

    if (!email || !email.includes('@')) {
      results.push({ tutorName, email: email || '未提供', success: false, error: '導師未設定有效 Email' });
      continue;
    }

    tSessions.sort((a, b) => a.sessionDate.localeCompare(b.sessionDate));

    const rowsHtml = tSessions.map((s: any) => renderPayrollSessionRowHtml(s)).join('');

    const htmlContent = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 820px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="background-color: #10b981; padding: 20px 24px; color: #ffffff;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 800;">iCanCode 到校課程月度支薪報告自動通知</h2>
          <p style="margin: 6px 0 0 0; font-size: 14px; opacity: 0.9;">核對月份：${monthStr} 月份</p>
        </div>
        
        <div style="padding: 24px;">
          <p style="font-size: 16px; color: #1f2937; margin-top: 0;">親愛的 <strong>${tutorName}</strong> 導師，你好：</p>
          <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">請檢視你在 <strong>${monthStr} 月份</strong> 之到校課程出糧統計報告與簽到紀錄：</p>

          <div style="display: flex; gap: 12px; margin: 16px 0; background-color: #f0fdf4; border: 1px solid #bbf7d0; padding: 16px; border-radius: 8px;">
            <div style="flex: 1;">
              <span style="font-size: 12px; color: #166534; font-weight: bold; display: block;">${monthStr} 預估總薪酬</span>
              <span style="font-size: 22px; color: #15803d; font-weight: 900;">$${totalPay} HKD</span>
            </div>
            <div style="flex: 1;">
              <span style="font-size: 12px; color: #166534; font-weight: bold; display: block;">總計時數 / 堂數</span>
              <span style="font-size: 16px; color: #166534; font-weight: bold;">${totalHours.toFixed(1)} 小時 (${checkedInCount}/${tSessions.length} 堂已簽到)</span>
            </div>
          </div>

          <table style="width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 12px; text-align: left; background-color: #ffffff; border-radius: 8px; overflow: hidden; border: 1px solid #e5e7eb;">
            ${renderPayrollTableHeaderHtml()}
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 4px; margin-top: 20px;">
            <p style="margin: 0; font-size: 13px; color: #92400e;">💡 <strong>注意事項：</strong>未簽到之課堂將暫不計入實際發放糧款。請確認所有課堂均已如實簽到及填寫課堂筆記。如對金額或堂數有任何疑問，請於本月結算前儘快聯絡 Master / 管理員。</p>
          </div>

          <hr style="border: none; border-top: 1px solid #f3f4f6; margin: 24px 0;" />
          <p style="font-size: 12px; color: #9ca3af; margin: 0; text-align: center;">此郵件由 iCanCode 自動支薪提醒系統發送，請勿直接回覆。</p>
        </div>
      </div>
    `;

    try {
      const sendResult = await resend.emails.send({
        from: sender,
        to: [email],
        subject: `[iCanCode 到校課程自動提醒] ${monthStr} 月份支薪報告核對通知 - ${tutorName} 導師`,
        html: htmlContent
      });

      if (sendResult.error) {
        results.push({ tutorName, email, success: false, error: sendResult.error.message || JSON.stringify(sendResult.error) });
      } else {
        results.push({ tutorName, email, success: true });
      }
    } catch (err: any) {
      results.push({ tutorName, email, success: false, error: err.message || '發送異常' });
    }
  }

  const sentCount = results.filter(r => r.success).length;
  const failedCount = results.filter(r => !r.success).length;
  return { sentCount, failedCount, details: results };
}

function startBackgroundScheduler() {
  console.log("[Auto-Reminder Scheduler] Background ticker started (30s interval).");

  setInterval(async () => {
    try {
      const config = loadAutoReminderConfig();
      const apiKey = config.resendApiKey || process.env.RESEND_API_KEY;
      if (!apiKey) return;

      const nowHk = getHongKongDateTime();

      // 1. Shift Schedule Reminder
      if (config.autoShiftReminder && config.autoShiftReminder.enabled) {
        const scheduledDay = String(config.autoShiftReminder.day); // "0" to "6"
        const scheduledTime = config.autoShiftReminder.time; // "20:00"

        if (
          String(nowHk.dayOfWeek) === scheduledDay &&
          nowHk.timeStr === scheduledTime &&
          config.autoShiftReminder.lastSentDate !== nowHk.dateStr
        ) {
          console.log(`[Auto-Reminder] Triggering Auto Shift Schedule Reminder at ${nowHk.dateStr} ${nowHk.timeStr}`);
          config.autoShiftReminder.lastSentDate = nowHk.dateStr;
          saveAutoReminderConfig(config);

          const res = await runAutoShiftReminderJob(apiKey);
          console.log("[Auto-Reminder] Shift Schedule Job Result:", res);
        }
      }

      // 2. School Course Payroll Reminder
      if (config.autoSchoolPayrollReminder && config.autoSchoolPayrollReminder.enabled) {
        const scheduledDay = String(config.autoSchoolPayrollReminder.day).padStart(2, '0'); // "28"
        const scheduledTime = config.autoSchoolPayrollReminder.time; // "20:00"

        if (
          nowHk.dayOfMonthStr === scheduledDay &&
          nowHk.timeStr === scheduledTime &&
          config.autoSchoolPayrollReminder.lastSentDate !== nowHk.dateStr
        ) {
          console.log(`[Auto-Reminder] Triggering Auto School Payroll Reminder at ${nowHk.dateStr} ${nowHk.timeStr}`);
          config.autoSchoolPayrollReminder.lastSentDate = nowHk.dateStr;
          saveAutoReminderConfig(config);

          const res = await runAutoSchoolPayrollJob(apiKey);
          console.log("[Auto-Reminder] School Payroll Job Result:", res);
        }
      }
    } catch (err) {
      console.error("[Auto-Reminder Scheduler Error]", err);
    }
  }, 30000);
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  const apiRateLimitConfig = readApiRateLimitConfig();
  if (process.env.RAILWAY_SERVICE_ID && !apiRateLimitConfig.trustRailwayEdge) {
    console.warn('[API rate limit] Railway edge trust is not enabled; limits use the socket peer and may be shared. See docs/REQUEST-LIMITS.md.');
  }

  // Dedicated server credential only; never fall back to an anonymous client for identity/key management.
  const agentDatabase = process.env.SUPABASE_SERVICE_ROLE_KEY
    ? createClient(SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }) : null;
  const disabledAgentDatabase = { from() { throw new Error('Agent database is not configured.'); }, rpc() { throw new Error('Agent database is not configured.'); } };
  const portalAuth = createPortalAuth({ database: agentDatabase ?? disabledAgentDatabase, signingSecret: process.env.ICC_AGENT_SESSION_SECRET });
  const portalAccounts = createPortalAccounts({ database: agentDatabase ?? disabledAgentDatabase, auth: portalAuth, signingSecret: process.env.ICC_AGENT_SESSION_SECRET ?? '' });
  const securePortalCookies = Boolean(process.env.RAILWAY_SERVICE_ID) || !['development', 'test'].includes(process.env.NODE_ENV ?? '');
  const allowedOrigins = (process.env.PORTAL_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  app.use('/api', createApiRateLimiter(apiRateLimitConfig, undefined, request => {
    if (!request.path.startsWith('/portal/v1/data/')) return undefined;
    try { return portalAuth.rateIdentity(readPortalCookie(request, securePortalCookies)); }
    catch { return undefined; }
  }));
  app.use('/api/portal/v1', createPortalRouter({ auth: portalAuth, accounts: portalAccounts,
    business: createPortalBusiness({db: agentDatabase ?? disabledAgentDatabase, url: SUPABASE_URL, publicKey: SUPABASE_KEY, authenticate: portalAuth.authenticate}),
    publicCourse: createPortalPublicCourse(agentDatabase ?? disabledAgentDatabase, process.env.ICC_AGENT_SESSION_SECRET),
    rateLimitConfig: apiRateLimitConfig, production: securePortalCookies, allowedOrigins: allowedOrigins.length ? allowedOrigins : undefined }));
  app.use(['/api/auto-reminder-settings', '/api/trigger-auto-reminder-now', '/api/send-schedule-emails', '/api/send-school-payroll-emails'], portalMasterMiddleware(portalAuth, securePortalCookies, allowedOrigins));
  const agentUsers = createAgentUserAccess({ database: agentDatabase ?? disabledAgentDatabase,
    signingSecret: process.env.ICC_AGENT_SESSION_SECRET });
  const agentKeys = createAgentKeyStore({ database: agentDatabase ?? disabledAgentDatabase, userAccess: agentUsers });
  const assertAgentReady = () => assertAgentIdentityProtected(agentDatabase);
  app.use('/api/agent-access/v1', createAgentAccessRouter({ userAccess: agentUsers, keys: agentKeys,
    assertProtected: assertAgentReady, rateLimitConfig: apiRateLimitConfig }));
  app.use('/api/agent/v1', createAgentRouter({ imgBBKey: process.env.IMGBB_API_KEY || process.env.VITE_IMGBB_API_KEY, database: agentDatabase ?? disabledAgentDatabase, signingSecret: process.env.ICC_AGENT_SESSION_SECRET,
    authenticate: async header => { await assertAgentReady(); return agentKeys.authenticate(header); } }));
  app.use(express.json({ limit: "10mb" }));

  // API Route: Get Auto Reminder Settings
  app.get("/api/auto-reminder-settings", (req, res) => {
    const config = loadAutoReminderConfig();
    res.json({ ...config, resendApiKey: undefined, resendConfigured: Boolean(config.resendApiKey || process.env.RESEND_API_KEY) });
  });

  // API Route: Save Auto Reminder Settings
  app.post("/api/auto-reminder-settings", (req, res) => {
    const currentConfig = loadAutoReminderConfig();
    const { resendApiKey, autoShiftReminder, autoSchoolPayrollReminder } = req.body;

    if (resendApiKey !== undefined) currentConfig.resendApiKey = resendApiKey;
    if (autoShiftReminder !== undefined) {
      currentConfig.autoShiftReminder = {
        ...currentConfig.autoShiftReminder,
        ...autoShiftReminder
      };
    }
    if (autoSchoolPayrollReminder !== undefined) {
      currentConfig.autoSchoolPayrollReminder = {
        ...currentConfig.autoSchoolPayrollReminder,
        ...autoSchoolPayrollReminder
      };
    }

    saveAutoReminderConfig(currentConfig);
    res.json({ success: true, config: { ...currentConfig, resendApiKey: undefined, resendConfigured: Boolean(currentConfig.resendApiKey || process.env.RESEND_API_KEY) } });
  });

  // API Route: Trigger Auto Reminder Instantly (Test Button)
  app.post("/api/trigger-auto-reminder-now", async (req, res) => {
    try {
      const { type, customResendApiKey } = req.body; // 'shift' | 'school_payroll'
      const config = loadAutoReminderConfig();
      const apiKey = customResendApiKey || config.resendApiKey || process.env.RESEND_API_KEY;

      if (!apiKey) {
        return res.status(400).json({ error: "未設定 Resend API Key，無法發送郵件。" });
      }

      if (type === 'shift') {
        const result = await runAutoShiftReminderJob(apiKey);
        return res.json({ success: true, ...result });
      } else if (type === 'school_payroll') {
        const result = await runAutoSchoolPayrollJob(apiKey);
        return res.json({ success: true, ...result });
      } else {
        return res.status(400).json({ error: "無效的提醒類型" });
      }
    } catch (err: any) {
      console.error("Error in /api/trigger-auto-reminder-now:", err);
      return res.status(500).json({ error: err.message || "觸發失敗" });
    }
  });

  // API Route: Send Tutor Schedule Emails via Resend
  app.post("/api/send-schedule-emails", async (req, res) => {
    try {
      const {
        startDate,
        endDate,
        schedules, // Array of { tutorId, tutorName, email, shifts: [...] }
        customResendApiKey,
        fromEmail
      } = req.body;

      const apiKey = customResendApiKey || process.env.RESEND_API_KEY;

      if (!apiKey) {
        return res.status(400).json({
          error: "未設定 Resend API Key。請在 .env 中設定 RESEND_API_KEY，或在頁面中輸入 Resend API Key。"
        });
      }

      if (!schedules || !Array.isArray(schedules) || schedules.length === 0) {
        return res.status(400).json({ error: "沒有可發送的導師班表數據" });
      }

      const resend = new Resend(apiKey);
      const sender = fromEmail || "iCanCode 排班系統 <system@portal.icancode.app>";

      const results: { tutorName: string; email: string; success: boolean; error?: string }[] = [];

      for (const item of schedules) {
        const { tutorName, email, shifts } = item;

        if (!email || !email.includes("@")) {
          results.push({
            tutorName,
            email: email || "未提供",
            success: false,
            error: "導師未設定有效 Email"
          });
          continue;
        }

        if (!shifts || shifts.length === 0) {
          results.push({
            tutorName,
            email,
            success: false,
            error: "該日期範圍內無批准的排班"
          });
          continue;
        }

        // Build HTML Table for tutor's shifts
        const rowsHtml = shifts.map((s: any) => `
          <tr style="border-bottom: 1px solid #e5e7eb;">
            <td style="padding: 10px 12px; font-weight: bold; color: #111827;">${s.date}</td>
            <td style="padding: 10px 12px; font-family: monospace; color: #047857; font-weight: bold;">${s.startTime} - ${s.endTime}</td>
            <td style="padding: 10px 12px; font-weight: bold; color: #1d4ed8;">${s.branchName}</td>
            <td style="padding: 10px 12px; font-weight: bold; color: #6b21a8;">${s.workTypeText || s.workType}</td>
            <td style="padding: 10px 12px; color: #4b5563; font-size: 13px;">${s.adminNote || s.tutorNote || '--'}</td>
          </tr>
        `).join('');

        const htmlContent = `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
            <div style="background-color: #2563eb; padding: 20px 24px; color: #ffffff;">
              <h2 style="margin: 0; font-size: 20px; font-weight: 800;">iCanCode 導師排班通知</h2>
              <p style="margin: 6px 0 0 0; font-size: 14px; opacity: 0.9;">發送日期範圍：${startDate} 至 ${endDate}</p>
            </div>
            
            <div style="padding: 24px;">
              <p style="font-size: 16px; color: #1f2937; margin-top: 0;">親愛的 <strong>${tutorName}</strong> 導師，你好：</p>
              <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">以下為你在 <strong>${startDate} 至 ${endDate}</strong> 期間經 Master / Admin 審核批准的個人班表：</p>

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

        try {
          const sendResult = await resend.emails.send({
            from: sender,
            to: [email],
            subject: `[iCanCode 排班通知] ${tutorName} 導師個人班表 (${startDate} ~ ${endDate})`,
            html: htmlContent
          });

          if (sendResult.error) {
            results.push({
              tutorName,
              email,
              success: false,
              error: sendResult.error.message || JSON.stringify(sendResult.error)
            });
          } else {
            results.push({
              tutorName,
              email,
              success: true
            });
          }
        } catch (err: any) {
          results.push({
            tutorName,
            email,
            success: false,
            error: err.message || "發送郵件時發生未知錯誤"
          });
        }
      }

      const sentCount = results.filter(r => r.success).length;
      const failedCount = results.filter(r => !r.success).length;

      return res.json({
        success: true,
        sentCount,
        failedCount,
        details: results
      });
    } catch (error: any) {
      console.error("Error in /api/send-schedule-emails:", error);
      return res.status(500).json({ error: error.message || "伺服器內部錯誤" });
    }
  });

  // API Route: Send School Course Payroll Report Emails via Resend
  app.post("/api/send-school-payroll-emails", async (req, res) => {
    try {
      const {
        month, // e.g. "2026-08"
        payrolls, // Array of { tutorId, tutorName, email, sessions: [...], totalPay, totalHours, checkedInCount, totalCount }
        customResendApiKey,
        fromEmail
      } = req.body;

      const apiKey = customResendApiKey || process.env.RESEND_API_KEY;

      if (!apiKey) {
        return res.status(400).json({
          error: "未設定 Resend API Key。請在 .env 中設定 RESEND_API_KEY，或在頁面中輸入 Resend API Key。"
        });
      }

      if (!payrolls || !Array.isArray(payrolls) || payrolls.length === 0) {
        return res.status(400).json({ error: "沒有可發送的到校課程支薪報告數據" });
      }

      const resend = new Resend(apiKey);
      const sender = fromEmail || "iCanCode 到校課程管理系統 <system@portal.icancode.app>";

      const results: { tutorName: string; email: string; success: boolean; error?: string }[] = [];

      for (const item of payrolls) {
        const { tutorName, email, sessions, totalPay, totalHours, checkedInCount, totalCount } = item;

        if (!email || !email.includes("@")) {
          results.push({
            tutorName,
            email: email || "未提供",
            success: false,
            error: "導師未設定有效 Email"
          });
          continue;
        }

        if (!sessions || sessions.length === 0) {
          results.push({
            tutorName,
            email,
            success: false,
            error: "該月份無到校課程堂數紀錄"
          });
          continue;
        }

        // Build HTML Table for tutor's school course sessions in that month
        const rowsHtml = sessions.map((s: any) => renderPayrollSessionRowHtml(s)).join('');

        const htmlContent = `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 820px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
            <div style="background-color: #10b981; padding: 20px 24px; color: #ffffff;">
              <h2 style="margin: 0; font-size: 20px; font-weight: 800;">iCanCode 到校課程月度支薪報告核對通知</h2>
              <p style="margin: 6px 0 0 0; font-size: 14px; opacity: 0.9;">核對月份：${month} 月份</p>
            </div>
            
            <div style="padding: 24px;">
              <p style="font-size: 16px; color: #1f2937; margin-top: 0;">親愛的 <strong>${tutorName}</strong> 導師，你好：</p>
              <p style="font-size: 14px; color: #4b5563; line-height: 1.5;">請檢視你在 <strong>${month} 月份</strong> 之到校課程出糧統計報告與簽到紀錄：</p>

              <div style="display: flex; gap: 12px; margin: 16px 0; background-color: #f0fdf4; border: 1px solid #bbf7d0; padding: 16px; border-radius: 8px;">
                <div style="flex: 1;">
                  <span style="font-size: 12px; color: #166534; font-weight: bold; display: block;">${month} 預估總薪酬</span>
                  <span style="font-size: 22px; color: #15803d; font-weight: 900;">$${totalPay} HKD</span>
                </div>
                <div style="flex: 1;">
                  <span style="font-size: 12px; color: #166534; font-weight: bold; display: block;">總計時數 / 堂數</span>
                  <span style="font-size: 16px; color: #166534; font-weight: bold;">${totalHours} 小時 (${checkedInCount}/${totalCount} 堂已簽到)</span>
                </div>
              </div>

              <table style="width: 100%; border-collapse: collapse; margin: 20px 0; font-size: 12px; text-align: left; background-color: #ffffff; border-radius: 8px; overflow: hidden; border: 1px solid #e5e7eb;">
                ${renderPayrollTableHeaderHtml()}
                <tbody>
                  ${rowsHtml}
                </tbody>
              </table>

              <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px 16px; border-radius: 4px; margin-top: 20px;">
                <p style="margin: 0; font-size: 13px; color: #92400e;">💡 <strong>注意事項：</strong>未簽到之課堂將暫不計入實際發放糧款。請確認所有課堂均已如實簽到及填寫課堂筆記。如對金額或堂數有任何疑問，請於本月結算前儘快聯絡 Master / 管理員。</p>
              </div>

              <hr style="border: none; border-top: 1px solid #f3f4f6; margin: 24px 0;" />
              <p style="font-size: 12px; color: #9ca3af; margin: 0; text-align: center;">此郵件由 iCanCode 到校課程管理系統自動發送，請勿直接回覆。</p>
            </div>
          </div>
        `;

        try {
          const sendResult = await resend.emails.send({
            from: sender,
            to: [email],
            subject: `[iCanCode 到校課程] ${month} 月份支薪報告核對通知 - ${tutorName} 導師`,
            html: htmlContent
          });

          if (sendResult.error) {
            results.push({
              tutorName,
              email,
              success: false,
              error: sendResult.error.message || JSON.stringify(sendResult.error)
            });
          } else {
            results.push({
              tutorName,
              email,
              success: true
            });
          }
        } catch (err: any) {
          results.push({
            tutorName,
            email,
            success: false,
            error: err.message || "發送郵件時發生未知錯誤"
          });
        }
      }

      const sentCount = results.filter(r => r.success).length;
      const failedCount = results.filter(r => !r.success).length;

      return res.json({
        success: true,
        sentCount,
        failedCount,
        details: results
      });
    } catch (error: any) {
      console.error("Error in /api/send-school-payroll-emails:", error);
      return res.status(500).json({ error: error.message || "伺服器內部錯誤" });
    }
  });

  // Vite middleware in development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.use((req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  startBackgroundScheduler();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
