import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {
  AgentEngine,
  appendSentToMaildir,
  buildRfc822Message,
  countStarredMaildirMessages,
  decodeImapUtf7,
  deleteMaildirMessage,
  emptyMaildirFolder,
  folderToMaildirSubdir,
  listMaildirFolders,
  listMaildirMessages,
  moveMaildirMessage,
  readMaildirMessage,
  readMaildirThread,
  saveMaildirDraft,
  sendSmtpMessage,
  syncImapToMaildir,
  updateMaildirFlags,
} from "../dist/index.js";

test("decodeImapUtf7 and folderToMaildirSubdir map standard and custom folders safely", () => {
  assert.equal(decodeImapUtf7("INBOX"), "INBOX");
  assert.equal(decodeImapUtf7("R&AOk-sum&AOk-"), "Résumé");
  assert.equal(decodeImapUtf7("Q&-A"), "Q&A");

  assert.equal(folderToMaildirSubdir("INBOX"), "");
  assert.equal(folderToMaildirSubdir("Sent Items"), ".Sent");
  assert.equal(folderToMaildirSubdir("Drafts"), ".Drafts");
  assert.equal(folderToMaildirSubdir("Deleted Items"), ".Trash");
  assert.equal(folderToMaildirSubdir("Archive"), ".Archive");
  assert.equal(folderToMaildirSubdir("Clients/Acme"), ".Clients.Acme");
  assert.equal(folderToMaildirSubdir("../../etc/passwd"), ".etc.passwd");
});

test("AgentEngine provisions Maildir mailbox, generates real 2048-bit RSA DKIM key, and verifies credentials", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-mail-test-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const dkim = await engine.generateMailDomainDkim("example.com");
    assert.ok(dkim.publicKeyBase64.length > 250);
    const privPem = await fs.readFile(dkim.privateKeyPath, "utf8");
    assert.match(privPem, /BEGIN PRIVATE KEY/);

    const mb = await engine.provisionMailboxAccount({
      domain: "example.com",
      localPart: "info",
      email: "info@example.com",
      password: "TitanBackupPassword!2026",
      quotaMb: 2048,
    });

    const passwdText = await fs.readFile(path.join(tmpRoot, "mail", "users.passwd"), "utf8");
    assert.match(passwdText, /^info@example\.com:\{SSHA256\}/m);
    assert.doesNotMatch(passwdText, /userdb_quota_rule=\*:storage=/);
    // Verify exact Dovecot passwd-file column alignment: user:pass:uid:gid:gecos:home:shell:extra
    const passwdCols = passwdText.trim().split(":");
    assert.equal(passwdCols.length, 8);
    assert.equal(passwdCols[0], "info@example.com");
    assert.equal(passwdCols[5], mb.mailboxRoot);
    assert.equal(passwdCols[7], "");

    const okAuth = await engine.verifyMailboxCredentials(
      "info@example.com",
      "TitanBackupPassword!2026"
    );
    assert.equal(okAuth.valid, true);
    assert.equal(okAuth.domain, "example.com");
    assert.equal(okAuth.localPart, "info");

    const badAuth = await engine.verifyMailboxCredentials("info@example.com", "wrong");
    assert.equal(badAuth.valid, false);

    const folders = await listMaildirFolders(mb.maildirRoot);
    assert.ok(folders.some((f) => f.id === "INBOX"));
    assert.ok(folders.some((f) => f.id === ".Sent"));
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("syncImapToMaildir downloads all folders, attachments, and flags with deduplication", async () => {
  const eml1 = [
    "From: Alice <alice@titan-source.test>",
    "To: info@example.com",
    "Subject: =?UTF-8?B?SGVsbG8gVGl0YW4gQmFja3Vw?=",
    "Message-ID: <msg-1@titan-source.test>",
    "Date: Thu, 20 Nov 2026 10:00:00 +0000",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="BOUND42"',
    "",
    "--BOUND42",
    "Content-Type: text/html; charset=utf-8",
    "",
    '<div><p>Hello <b>Titan</b>!</p><script>alert(1)</script></div>',
    "--BOUND42",
    "Content-Type: text/plain; name=\"invoice.txt\"",
    "Content-Disposition: attachment; filename=\"invoice.txt\"",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("Invoice #1001 - Paid", "utf8").toString("base64"),
    "--BOUND42--",
    "",
  ].join("\r\n");

  const eml2 = [
    "From: info@example.com",
    "To: client@example.org",
    "Subject: Sent Quote",
    "Message-ID: <msg-2@titan-source.test>",
    "Date: Fri, 21 Nov 2026 12:30:00 +0000",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Please find the attached quote.",
    "",
  ].join("\r\n");

  // Start lightweight mock IMAP server
  let currentFolder = "INBOX";
  const server = net.createServer((socket) => {
    socket.write("* OK Mock Titan IMAP4rev1 ready\r\n");
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      while (buf.includes("\r\n")) {
        const idx = buf.indexOf("\r\n");
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const space = line.indexOf(" ");
        const tag = line.slice(0, space);
        const cmd = line.slice(space + 1);

        if (cmd.startsWith("LOGIN ")) {
          if (cmd.includes('"secret"pass"'.replace(/"/g, '\\"')) || cmd.includes("secretpass")) {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else {
            socket.write(`${tag} NO Invalid credentials\r\n`);
          }
        } else if (cmd.startsWith("LIST ")) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          socket.write('* LIST (\\Sent) "/" "Sent Items"\r\n');
          socket.write(`${tag} OK LIST completed\r\n`);
        } else if (cmd.startsWith("EXAMINE ")) {
          currentFolder = cmd.includes("Sent Items") ? "Sent Items" : "INBOX";
          socket.write(`* OK [UIDVALIDITY ${currentFolder === "INBOX" ? "101" : "202"}] UIDs valid\r\n`);
          socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`);
        } else if (cmd === "UID SEARCH ALL") {
          socket.write(`* SEARCH ${currentFolder === "INBOX" ? "10" : "20"}\r\n`);
          socket.write(`${tag} OK UID SEARCH completed\r\n`);
        } else if (cmd.startsWith("UID FETCH ")) {
          const payload = currentFolder === "INBOX" ? eml1 : eml2;
          const rawBuf = Buffer.from(payload, "utf8");
          const flags = currentFolder === "INBOX" ? "\\Seen \\Flagged" : "\\Seen";
          socket.write(
            `* 1 FETCH (UID ${currentFolder === "INBOX" ? "10" : "20"} FLAGS (${flags}) INTERNALDATE "20-Nov-2026 10:00:00 +0000" RFC822 {${rawBuf.length}}\r\n`
          );
          socket.write(rawBuf);
          socket.write(")\r\n");
          socket.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (cmd === "LOGOUT") {
          socket.write("* BYE logging out\r\n");
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} BAD Unknown command\r\n`);
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-imap-sync-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const mb = await engine.provisionMailboxAccount({
      domain: "example.com",
      localPart: "info",
      email: "info@example.com",
      password: "localPassword123",
      quotaMb: 1024,
    });

    // First sync: copies 2 messages across 2 folders
    const first = await syncImapToMaildir({
      sourceHost: "127.0.0.1",
      sourcePort: port,
      useTls: false,
      sourceEmail: "info@example.com",
      sourcePassword: "secretpass",
      mailboxRoot: mb.mailboxRoot,
    });
    assert.equal(first.foldersSynced, 2);
    assert.equal(first.totalMessages, 2);
    assert.equal(first.messagesCopied, 2);
    assert.equal(first.skippedExisting, 0);

    // Second sync: deduplicates both messages!
    const second = await syncImapToMaildir({
      sourceHost: "127.0.0.1",
      sourcePort: port,
      useTls: false,
      sourceEmail: "info@example.com",
      sourcePassword: "secretpass",
      mailboxRoot: mb.mailboxRoot,
    });
    assert.equal(second.messagesCopied, 0);
    assert.equal(second.skippedExisting, 2);

    // Verify Maildir reader loads INBOX & Sent, sanitizes <script>, and extracts attachment
    const inboxList = await listMaildirMessages(mb.maildirRoot, "INBOX");
    assert.equal(inboxList.total, 1);
    assert.equal(inboxList.messages[0].subject, "Hello Titan Backup");
    assert.equal(inboxList.messages[0].unread, false);
    assert.equal(inboxList.messages[0].flagged, true);

    const { detail, attachmentPayloads } = await readMaildirMessage(
      mb.maildirRoot,
      "INBOX",
      inboxList.messages[0].id
    );
    assert.match(detail.htmlBody, /Hello <b>Titan<\/b>!/);
    assert.doesNotMatch(detail.htmlBody, /<script>/i);
    assert.equal(detail.attachments.length, 1);
    assert.equal(detail.attachments[0].filename, "invoice.txt");
    assert.equal(attachmentPayloads[0].data.toString("utf8"), "Invoice #1001 - Paid");

    const sentList = await listMaildirMessages(mb.maildirRoot, ".Sent");
    assert.equal(sentList.total, 1);
    assert.equal(sentList.messages[0].subject, "Sent Quote");
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    server.close();
  }
});

test("Maildir actions support rich MIME, CID inline images, drafts, flags, move, trash, and empty folder", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-mail-actions-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const mb = await engine.provisionMailboxAccount({
      domain: "example.com",
      localPart: "desk",
      email: "desk@example.com",
      password: "DeskPassword123!",
      quotaMb: 1024,
    });

    // 1. Verify MIME builder (UTF-8 subject, HTML + plain, attachments, Bcc visibility)
    const outgoing = buildRfc822Message({
      from: "desk@example.com",
      to: "guest@example.org",
      cc: "team@example.com",
      bcc: "secret@example.com",
      subject: "Booking Confirmed — Suite #4",
      html: "<p>Hello <strong>Guest</strong></p>",
      inReplyTo: "<orig-1@example.org>",
      references: "<orig-1@example.org>",
      attachments: [
        {
          filename: "voucher.txt",
          contentType: "text/plain",
          data: Buffer.from("Voucher OK", "utf8"),
        },
      ],
      includeBccHeader: false,
    });
    assert.match(outgoing.rawMessage, /Content-Type: multipart\/mixed/i);
    assert.match(outgoing.rawMessage, /Content-Type: multipart\/alternative/i);
    assert.match(outgoing.rawMessage, /In-Reply-To: <orig-1@example\.org>/);
    assert.doesNotMatch(outgoing.rawMessage, /^Bcc:/m);
    assert.match(outgoing.rawMessage, /filename="voucher\.txt"/);

    // 2. Write an unread message with an inline CID image into INBOX/new
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const cidEml = [
      "From: Sender <sender@example.org>",
      "To: desk@example.com",
      "Subject: Inline Signature Logo",
      "Message-ID: <cid-test@example.org>",
      "Date: Fri, 21 Nov 2026 15:00:00 +0000",
      "MIME-Version: 1.0",
      'Content-Type: multipart/related; boundary="CIDBOUND"',
      "",
      "--CIDBOUND",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Signature below:</p><img src="cid:siglogo@example.org" />',
      "--CIDBOUND",
      'Content-Type: image/png; name="logo.png"',
      "Content-ID: <siglogo@example.org>",
      "Content-Transfer-Encoding: base64",
      "",
      tinyPng.toString("base64"),
      "--CIDBOUND--",
      "",
    ].join("\r\n");

    const rawFilename = "1732201200.M100P1.host";
    await fs.writeFile(
      path.join(mb.maildirRoot, "new", rawFilename),
      cidEml,
      "utf8"
    );

    const unreadList = await listMaildirMessages(mb.maildirRoot, "INBOX", {
      unreadOnly: true,
    });
    assert.equal(unreadList.total, 1);
    assert.equal(unreadList.messages[0].unread, true);
    assert.equal(unreadList.messages[0].hasAttachments, false);

    // Reading with markRead=true moves/renames to cur/:2,S and resolves cid: to data:image/png
    const readRes = await readMaildirMessage(
      mb.maildirRoot,
      "INBOX",
      rawFilename,
      { markRead: true }
    );
    assert.equal(readRes.detail.unread, false);
    assert.match(readRes.detail.id, /:2,.*S/);
    assert.match(
      readRes.detail.htmlBody,
      /data:image\/png;base64,iVBORw0KGgo/
    );

    // 3. Star + Replied flag updates & virtual __STARRED__ folder
    const starred = await updateMaildirFlags(
      mb.maildirRoot,
      "INBOX",
      readRes.detail.id,
      { flagged: true, replied: true }
    );
    assert.equal(starred.flagged, true);
    assert.equal(starred.replied, true);
    assert.equal(await countStarredMaildirMessages(mb.maildirRoot), 1);

    const starredList = await listMaildirMessages(mb.maildirRoot, "__STARRED__");
    assert.equal(starredList.total, 1);
    assert.equal(starredList.messages[0].id, starred.id);

    // 4. Move to Archive, then delete to Trash, then empty Trash
    const archived = await moveMaildirMessage(
      mb.maildirRoot,
      "INBOX",
      starred.id,
      ".Archive"
    );
    assert.equal(archived.folder, ".Archive");
    assert.equal((await listMaildirMessages(mb.maildirRoot, "INBOX")).total, 0);
    assert.equal(
      (await listMaildirMessages(mb.maildirRoot, ".Archive")).total,
      1
    );

    const trashed = await deleteMaildirMessage(
      mb.maildirRoot,
      ".Archive",
      archived.id,
      false
    );
    assert.equal(trashed.deletedPermanently, false);
    assert.equal(trashed.movedToFolder, ".Trash");
    assert.equal((await listMaildirMessages(mb.maildirRoot, ".Trash")).total, 1);

    await assert.rejects(() => emptyMaildirFolder(mb.maildirRoot, "INBOX"));
    const emptied = await emptyMaildirFolder(mb.maildirRoot, ".Trash");
    assert.equal(emptied.removedCount, 1);
    assert.equal((await listMaildirMessages(mb.maildirRoot, ".Trash")).total, 0);

    // 5. Draft save & update replaces previous draft file cleanly
    const firstDraft = await saveMaildirDraft(mb.maildirRoot, {
      from: "desk@example.com",
      to: "client@example.org",
      bcc: "audit@example.com",
      subject: "Draft v1",
      html: "<p>Initial draft</p>",
    });
    const draftsAfter1 = await listMaildirMessages(mb.maildirRoot, ".Drafts");
    assert.equal(draftsAfter1.total, 1);
    assert.equal(draftsAfter1.messages[0].draft, true);

    const secondDraft = await saveMaildirDraft(mb.maildirRoot, {
      from: "desk@example.com",
      to: "client@example.org",
      bcc: "audit@example.com",
      subject: "Draft v2",
      html: "<p>Updated draft</p>",
      existingDraftId: firstDraft.draftId,
    });
    const draftsAfter2 = await listMaildirMessages(mb.maildirRoot, ".Drafts");
    assert.equal(draftsAfter2.total, 1);
    assert.equal(draftsAfter2.messages[0].subject, "Draft v2");

    const draftDetail = await readMaildirMessage(
      mb.maildirRoot,
      ".Drafts",
      secondDraft.draftId,
      { markRead: false }
    );
    assert.equal(draftDetail.detail.bcc, "audit@example.com");
    assert.match(draftDetail.detail.htmlBody, /Updated draft/);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("listMaildirMessages sorts strictly in received descending order and paginates with hasMore/nextOffset", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-mail-sort-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const mb = await engine.provisionMailboxAccount({
      domain: "example.com",
      localPart: "inboxtest",
      email: "inboxtest@example.com",
      password: "SortPassword123!",
      quotaMb: 1024,
    });

    const curDir = path.join(mb.maildirRoot, "cur");
    const newDir = path.join(mb.maildirRoot, "new");

    // Oldest message
    await fs.writeFile(
      path.join(curDir, "1700000001.M1P1.host:2,S"),
      [
        "Received: from mail.sender.test by mail.example.com; Mon, 16 Nov 2026 08:00:00 +0000 (UTC)",
        "From: oldest@example.org",
        "To: inboxtest@example.com",
        "Subject: Message 1 Oldest",
        "Date: Mon, 16 Nov 2026 07:55:00 +0000 (BDT)",
        "",
        "Body 1",
      ].join("\r\n"),
      "utf8"
    );

    // Middle message (has parenthesized TZ in Date)
    await fs.writeFile(
      path.join(curDir, "1700000002.M2P1.host:2,S"),
      [
        "From: middle@example.org",
        "To: inboxtest@example.com",
        "Subject: Message 2 Middle",
        "Date: Wed, 18 Nov 2026 12:00:00 +0600 (BDT)",
        "",
        "Body 2",
      ].join("\r\n"),
      "utf8"
    );

    // Newest received message (arrived today even though sender Date was earlier)
    await fs.writeFile(
      path.join(newDir, "1700000003.M3P1.host"),
      [
        "Received: from mail-sor-f41.google.com by mail.example.com; Fri, 20 Nov 2026 18:30:00 +0000",
        "From: newest@example.org",
        "To: inboxtest@example.com",
        "Subject: Message 3 Newest Received",
        "Date: Tue, 17 Nov 2026 09:00:00 +0000",
        "",
        "Body 3",
      ].join("\r\n"),
      "utf8"
    );

    // Bogus future year 2099 message — must be clamped to mtime, not pinned above everything
    const bogusPath = path.join(curDir, "1700000000.M0P1.host:2,S");
    await fs.writeFile(
      bogusPath,
      [
        "From: spam@example.org",
        "To: inboxtest@example.com",
        "Subject: Bogus Future Date",
        "Date: Fri, 01 Jan 2099 00:00:00 +0000",
        "",
        "Body 0",
      ].join("\r\n"),
      "utf8"
    );
    const pastTime = new Date("2026-11-10T00:00:00Z");
    await fs.utimes(bogusPath, pastTime, pastTime);

    // Page 1 (limit 2)
    const page1 = await listMaildirMessages(mb.maildirRoot, "INBOX", {
      offset: 0,
      limit: 2,
    });
    assert.equal(page1.total, 4);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextOffset, 2);
    assert.deepEqual(
      page1.messages.map((m) => m.subject),
      ["Message 3 Newest Received", "Message 2 Middle"]
    );

    // Page 2 (offset 2, limit 2)
    const page2 = await listMaildirMessages(mb.maildirRoot, "INBOX", {
      offset: page1.nextOffset,
      limit: 2,
    });
    assert.equal(page2.total, 4);
    assert.equal(page2.hasMore, false);
    assert.equal(page2.nextOffset, 4);
    assert.deepEqual(
      page2.messages.map((m) => m.subject),
      ["Message 1 Oldest", "Bogus Future Date"]
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("sendSmtpMessage delivers replies over loopback SMTP and readMaildirThread groups Gmail-style conversation", async () => {
  const receivedCommands = [];
  let receivedData = "";

  const smtpServer = net.createServer((socket) => {
    socket.write("220 mock-postfix.local ESMTP Postfix\r\n");
    let inData = false;
    let buf = "";

    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (inData) {
        const endIdx = buf.indexOf("\r\n.\r\n");
        if (endIdx !== -1) {
          receivedData = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          inData = false;
          socket.write("250 2.0.0 Ok: queued as MOCK12345\r\n");
        }
        return;
      }

      while (buf.includes("\r\n")) {
        const idx = buf.indexOf("\r\n");
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        receivedCommands.push(line);

        if (line.startsWith("EHLO ")) {
          socket.write("250-mock-postfix.local\r\n250-STARTTLS\r\n250 OK\r\n");
        } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
          socket.write("250 2.1.0 Ok\r\n");
        } else if (line === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
          break;
        } else if (line === "QUIT") {
          socket.write("221 2.0.0 Bye\r\n");
          socket.end();
        } else {
          socket.write("502 Unknown command\r\n");
        }
      }
    });
  });

  await new Promise((resolve) => smtpServer.listen(0, "127.0.0.1", resolve));
  const addr = smtpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "wpcloud-thread-test-"));
  try {
    const engine = new AgentEngine({ wpcloudRoot: tmpRoot, dryRun: true });
    const mb = await engine.provisionMailboxAccount({
      domain: "example.com",
      localPart: "info",
      email: "info@example.com",
      password: "ThreadPassword123!",
      quotaMb: 1024,
    });

    // Original incoming email in INBOX
    const origId = "1732200001.M1P1.host:2,S";
    await fs.writeFile(
      path.join(mb.maildirRoot, "cur", origId),
      [
        "Received: from mail.sender.test by mail.example.com; Wed, 18 Nov 2026 10:00:00 +0000",
        "From: Guest <guest@example.org>",
        "To: info@example.com",
        "Subject: Room Reservation Inquiry",
        "Message-ID: <orig-100@example.org>",
        "Date: Wed, 18 Nov 2026 10:00:00 +0000",
        "",
        "Do you have a deluxe room available?",
      ].join("\r\n"),
      "utf8"
    );

    // Unrelated email in INBOX (must NOT appear in thread)
    await fs.writeFile(
      path.join(mb.maildirRoot, "cur", "1732200002.M2P1.host:2,S"),
      [
        "From: Billing <billing@example.net>",
        "To: info@example.com",
        "Subject: Monthly Invoice",
        "Message-ID: <inv-999@example.net>",
        "Date: Wed, 18 Nov 2026 11:00:00 +0000",
        "",
        "Invoice attached.",
      ].join("\r\n"),
      "utf8"
    );

    // Send a reply via sendSmtpMessage (skips loopback STARTTLS cleanly!)
    const sent = await sendSmtpMessage({
      host: "127.0.0.1",
      port,
      from: "info@example.com",
      to: "guest@example.org",
      subject: "Re: Room Reservation Inquiry",
      html: "<p>Yes, we have availability!</p>",
      inReplyTo: "<orig-100@example.org>",
      references: "<orig-100@example.org>",
    });

    assert.ok(receivedCommands.includes("MAIL FROM:<info@example.com>"));
    assert.ok(receivedCommands.includes("RCPT TO:<guest@example.org>"));
    assert.ok(!receivedCommands.includes("STARTTLS"));
    assert.match(receivedData, /In-Reply-To: <orig-100@example\.org>/);

    // Save reply to .Sent, just like /api/webmail does
    await appendSentToMaildir(mb.maildirRoot, sent.rawMessage);

    // Load Gmail-style conversation thread from the original INBOX message
    const thread = await readMaildirThread(mb.maildirRoot, "INBOX", origId, {
      markRead: false,
      selfEmail: "info@example.com",
    });

    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[0].folder, "INBOX");
    assert.equal(thread.messages[0].subject, "Room Reservation Inquiry");
    assert.equal(thread.messages[1].folder, ".Sent");
    assert.equal(thread.messages[1].subject, "Re: Room Reservation Inquiry");
    assert.ok(thread.messages[1].timestamp >= thread.messages[0].timestamp);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
    smtpServer.close();
  }
});

