import db from "../db/db.js";

const BREVO_EMAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email";
const BREVO_CONTACTS_ENDPOINT = "https://api.brevo.com/v3/contacts";

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

async function getBrevoErrorDetails(response) {
  try {
    const body = await response.json();
    const code = typeof body?.code === "string" ? body.code : "";
    const message = typeof body?.message === "string" ? body.message : "";
    return [code, message].filter(Boolean).join(": ");
  } catch (error) {
    console.error("Could not read Brevo error details:", error);
    return "";
  }
}

async function resetEmailClaim(adminId) {
  try {
    await db.promise().query(
      "UPDATE admins SET email_status = 'pending' WHERE id = ? AND email_status = 'sending'",
      [adminId]
    );
  } catch (error) {
    console.log("Could not reset first-login email status:", error);
  }
}

export async function sendFirstLoginWelcomeEmail(admin) {
  const apiKey = process.env.BREVO_API_KEY?.trim() || process.env.API_KEY?.trim();
  const senderEmail = process.env.BREVO_SENDER_EMAIL?.trim();
  const rawUserListId = process.env.BREVO_USER_LIST_ID?.trim();
  const userListId = Number(rawUserListId);

  if (!apiKey || !senderEmail || !rawUserListId) {
    console.error(
      `Brevo signup sync is not configured. Missing: ${[
        !apiKey && "API_KEY (or BREVO_API_KEY)",
        !senderEmail && "BREVO_SENDER_EMAIL",
        !rawUserListId && "BREVO_USER_LIST_ID",
      ].filter(Boolean).join(", ")}.`
    );
    return;
  }

  if (!Number.isSafeInteger(userListId) || userListId <= 0) {
    console.error("BREVO_USER_LIST_ID must be a positive integer.");
    return;
  }

  let claimResult;
  try {
    [claimResult] = await db.promise().query(
      "UPDATE admins SET email_status = 'sending' WHERE id = ? AND email_status = 'pending'",
      [admin.id]
    );
  } catch (error) {
    console.log("Could not claim the first-login email:", error);
    return;
  }

  if (claimResult.affectedRows !== 1) {
    return;
  }

  const contactsController = new AbortController();
  const contactsTimeout = setTimeout(() => contactsController.abort(), 10000);
  let contactsResponse;
  const phoneDigits = String(admin.contact || "").replace(/\D/g, "");
  const attributes = {
    FIRSTNAME: String(admin.firstName || "").trim(),
    LASTNAME: String(admin.lastName || "").trim(),
    ...(phoneDigits ? { WHATSAPP: phoneDigits } : {}),
  };

  try {
    contactsResponse = await fetch(BREVO_CONTACTS_ENDPOINT, {
      method: "POST",
      headers: {
        accept: "application/json",
        "api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: admin.email,
        attributes,
        listIds: [userListId],
        updateEnabled: true,
      }),
      signal: contactsController.signal,
    });
  } catch (error) {
    await resetEmailClaim(admin.id);
    console.log("Brevo contact-list request failed:", error);
    return;
  } finally {
    clearTimeout(contactsTimeout);
  }

  if (!contactsResponse.ok) {
    const providerError = await getBrevoErrorDetails(contactsResponse);
    await resetEmailClaim(admin.id);
    console.log(
      `Brevo rejected the contact-list request with HTTP ${contactsResponse.status}${providerError ? `: ${providerError}` : ""}.`
    );
    return;
  }

  console.info("Brevo contact added to the configured user list.");

  const firstName = String(admin.firstName || "").trim();
  const recipientName = [firstName, admin.lastName].filter(Boolean).join(" ");
  const greeting = firstName || "there";
  const senderName = process.env.BREVO_SENDER_NAME || "Mechanic Invoice Manager";

  const message = {
    sender: {
      email: senderEmail,
      name: senderName,
    },
    to: [{
      email: admin.email,
      ...(recipientName ? { name: recipientName } : {}),
    }],
    subject: "Welcome to Mechanic Invoice Manager!",
    htmlContent: `<html><body><p>Hello ${escapeHtml(greeting)},</p><p>Welcome to <strong>Mechanic Invoice Manager!</strong></p><p>We're excited to have you on board. Your account has been successfully created, and your workshop management journey starts here.</p><p>With Mechanic Invoice Manager, you can manage customers, vehicles, services, spare parts, estimates, invoices, expenses, taxes, reports, and much more — all in one place.</p><p>We're here to help you save time, stay organized, and focus on growing your workshop.</p><p><strong>Let's make managing your workshop easier than ever!</strong></p><p>Best Regards,<br><strong>Team Mechanic Invoice Manager</strong></p></body></html>`,
    textContent: `Hello ${greeting},\n\nWelcome to Mechanic Invoice Manager!\n\nWe're excited to have you on board. Your account has been successfully created, and your workshop management journey starts here.\n\nWith Mechanic Invoice Manager, you can manage customers, vehicles, services, spare parts, estimates, invoices, expenses, taxes, reports, and much more — all in one place.\n\nWe're here to help you save time, stay organized, and focus on growing your workshop.\n\nLet's make managing your workshop easier than ever!\n\nBest Regards,\nTeam Mechanic Invoice Manager`,
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  let response;

  try {
    response = await fetch(BREVO_EMAIL_ENDPOINT, {
      method: "POST",
      headers: {
        accept: "application/json",
        "api-key": apiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify(message),
      signal: controller.signal,
    });
  } catch (error) {
    await resetEmailClaim(admin.id);
    console.log("Brevo first-login email request failed:", error);
    return;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    await resetEmailClaim(admin.id);
    const providerError = await getBrevoErrorDetails(response);
    console.log(
      `Brevo rejected the first-login email with HTTP ${response.status}${providerError ? `: ${providerError}` : ""}.`
    );
    return;
  }

  try {
    const [result] = await db.promise().query(
      "UPDATE admins SET email_status = 'sent' WHERE id = ? AND email_status = 'sending'",
      [admin.id]
    );
    if (result.affectedRows !== 1) {
      console.error("Brevo accepted the first-login email, but email_status was not updated.");
      return;
    }
    console.info("Brevo accepted the first-login welcome email.");
  } catch (error) {
    console.log("Brevo accepted the first-login email, but its status could not be saved:", error);
  }
}
