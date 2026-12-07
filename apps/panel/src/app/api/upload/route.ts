import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { errorJsonResponse, requireScopedActor } from "@/lib/request-actor";
import {
  getActorUploadDir,
  getAgentEngine,
  reconcileUserStorageAndMaintenance,
} from "@/lib/store";

const execFileAsync = promisify(execFile);

const ALLOWED_UPLOAD_FILENAME =
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:zip|tar\.gz|tgz|tar|sql|sql\.gz)$/i;

async function sumDirectoryBytes(
  dir: string,
  excludeFileName?: string
): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "ENOENT") {
      return 0;
    }
    throw err;
  }

  let total = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    if (excludeFileName && entry.name === excludeFileName) continue;
    try {
      const st = await fs.stat(path.join(dir, entry.name));
      total += st.size;
    } catch {
      // skip vanished files
    }
  }
  return total;
}

async function getFileSizeOrZero(filePath: string): Promise<number> {
  try {
    const st = await fs.stat(filePath);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireScopedActor(req);
  if ("error" in auth) return auth.error;

  try {
    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const fileNameOverride = formData.get("fileName") as string | null;
    const chunkIndex = Number(formData.get("chunkIndex") ?? 0);
    const totalChunks = Number(formData.get("totalChunks") ?? 1);
    const totalSizeRaw = formData.get("totalSize");

    if (!file) {
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }

    if (
      !Number.isInteger(chunkIndex) ||
      chunkIndex < 0 ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      chunkIndex >= totalChunks
    ) {
      return NextResponse.json(
        { error: "Invalid chunkIndex or totalChunks parameter." },
        { status: 400 }
      );
    }

    const rawName = String(fileNameOverride || file.name || "").trim();
    if (
      !rawName ||
      rawName.includes("..") ||
      rawName.includes("/") ||
      rawName.includes("\\") ||
      rawName.includes("\0")
    ) {
      return NextResponse.json(
        { error: "Invalid filename: path traversal is not allowed." },
        { status: 400 }
      );
    }

    const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!ALLOWED_UPLOAD_FILENAME.test(safeName)) {
      return NextResponse.json(
        {
          error:
            "Unsupported upload file extension. Allowed: .zip, .tar.gz, .tgz, .tar, .sql, .sql.gz.",
        },
        { status: 400 }
      );
    }

    const engine = getAgentEngine();
    await engine.ensureDirectoryLayout();

    const uploadDir = getActorUploadDir(auth.actor);
    await fs.mkdir(uploadDir, { recursive: true });

    const targetPath = path.resolve(uploadDir, safeName);
    if (!targetPath.startsWith(uploadDir + path.sep)) {
      return NextResponse.json(
        { error: "Invalid upload destination path." },
        { status: 400 }
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());

    // Customer storage quota check BEFORE writing any chunk bytes
    if (auth.role === "customer") {
      const user = auth.user;
      if (user.storageExceeded) {
        return NextResponse.json(
          {
            error: `Storage quota exceeded (${user.storageUsedMb} MB / ${user.storageLimitMb} MB). Clear pending uploads or free up space before uploading.`,
          },
          { status: 413 }
        );
      }

      const limitBytes = user.storageLimitMb * 1024 * 1024;
      const breakdownNonUploadBytes = Math.round(
        ((user.storageBreakdown?.sitesMb || 0) +
          (user.storageBreakdown?.databasesMb || 0) +
          (user.storageBreakdown?.mailMb || 0)) *
          1024 *
          1024
      );
      const dbUsedBytes = Math.round((user.storageUsedMb || 0) * 1024 * 1024);
      const dbUploadsBytes = Math.round(
        (user.storageBreakdown?.uploadsMb || 0) * 1024 * 1024
      );
      const dbNonUploadBytes = Math.max(
        breakdownNonUploadBytes,
        dbUsedBytes - dbUploadsBytes
      );

      const otherUploadsBytes = await sumDirectoryBytes(uploadDir, safeName);
      const currentTargetBytes =
        chunkIndex === 0 ? 0 : await getFileSizeOrZero(targetPath);

      if (chunkIndex > 0 && currentTargetBytes === 0) {
        try {
          await fs.access(targetPath);
        } catch {
          return NextResponse.json(
            { error: "Upload session missing initial chunk." },
            { status: 400 }
          );
        }
      }

      const currentUsedBytes =
        dbNonUploadBytes + otherUploadsBytes + currentTargetBytes;
      const remainingBytes = Math.max(0, limitBytes - currentUsedBytes);
      const remainingBeforeTargetBytes = Math.max(
        0,
        limitBytes - (dbNonUploadBytes + otherUploadsBytes)
      );

      let declaredTotalSize = NaN;
      if (totalSizeRaw !== null && totalSizeRaw !== "") {
        declaredTotalSize = Number(totalSizeRaw);
        if (!Number.isFinite(declaredTotalSize) || declaredTotalSize < 0) {
          return NextResponse.json(
            { error: "Invalid totalSize parameter." },
            { status: 400 }
          );
        }
      }

      const minProjectedUploadBytes =
        chunkIndex === 0 && totalChunks > 1
          ? (totalChunks - 1) * bytes.length + 1
          : bytes.length;

      const exceedsChunk = bytes.length > remainingBytes;
      const exceedsProjected = minProjectedUploadBytes > remainingBytes;
      const exceedsDeclared =
        Number.isFinite(declaredTotalSize) &&
        declaredTotalSize > remainingBeforeTargetBytes;

      if (exceedsChunk || exceedsProjected || exceedsDeclared) {
        if (chunkIndex > 0) {
          await fs.rm(targetPath, { force: true });
          await reconcileUserStorageAndMaintenance(auth.actor.id);
        }
        return NextResponse.json(
          {
            error: `Upload exceeds your remaining storage quota (${Math.round(
              remainingBytes / (1024 * 1024)
            )} MB remaining of ${user.storageLimitMb} MB).`,
          },
          { status: 413 }
        );
      }
    }

    if (chunkIndex === 0) {
      await fs.writeFile(targetPath, bytes);
    } else {
      await fs.appendFile(targetPath, bytes);
    }

    const isCompleted = chunkIndex + 1 >= totalChunks;

    if (isCompleted && auth.actor.role === "customer") {
      await reconcileUserStorageAndMaintenance(auth.actor.id);
    }

    let detectedDbName = "";
    let detectedDbUser = "";
    let detectedDbPassword = "";
    let detectedTablePrefix = "wp_";
    let detectedOldDomain = "";

    // If an archive (.zip) was uploaded and completed, inspect wp-config.php inside it
    if (isCompleted && safeName.toLowerCase().endsWith(".zip")) {
      try {
        const { stdout } = await execFileAsync(
          "unzip",
          ["-p", targetPath, "*wp-config.php"],
          { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
        );
        if (stdout) {
          const dbNameMatch = stdout.match(
            /define\s*\(\s*['"]DB_NAME['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i
          );
          if (dbNameMatch && dbNameMatch[1]) detectedDbName = dbNameMatch[1];

          const dbUserMatch = stdout.match(
            /define\s*\(\s*['"]DB_USER['"]\s*,\s*['"]([^'"]+)['"]\s*\)/i
          );
          if (dbUserMatch && dbUserMatch[1]) detectedDbUser = dbUserMatch[1];

          const dbPassMatch = stdout.match(
            /define\s*\(\s*['"]DB_PASSWORD['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i
          );
          if (dbPassMatch && dbPassMatch[1])
            detectedDbPassword = dbPassMatch[1];

          const prefixMatch = stdout.match(
            /\$table_prefix\s*=\s*['"]([^'"]+)['"]\s*;/i
          );
          if (prefixMatch && prefixMatch[1])
            detectedTablePrefix = prefixMatch[1];
        }
      } catch {
        // wp-config.php may be absent or named differently; proceed gracefully
      }
    }

    // If this is a SQL dump on the first or final chunk, inspect sample content for database name, table prefix & siteurl
    if (
      (safeName.toLowerCase().endsWith(".sql") ||
        safeName.toLowerCase().endsWith(".sql.gz")) &&
      (chunkIndex === 0 || isCompleted)
    ) {
      let snippet = "";
      try {
        const fd = await fs.open(targetPath, "r");
        const buf = Buffer.alloc(131072);
        const { bytesRead } = await fd.read(buf, 0, 131072, 0);
        await fd.close();
        snippet = buf.subarray(0, bytesRead).toString("utf8");
      } catch {
        snippet = bytes
          .subarray(0, Math.min(bytes.length, 65536))
          .toString("utf8");
      }

      const prefixMatch = snippet.match(
        /CREATE TABLE (?:IF NOT EXISTS )?`?([a-zA-Z0-9_]+?)options`?/i
      );
      if (prefixMatch && prefixMatch[1]) {
        detectedTablePrefix = prefixMatch[1];
      }
      const urlMatch = snippet.match(
        /'siteurl'\s*,\s*'https?:\/\/([^/'"]+)/i
      );
      if (urlMatch && urlMatch[1]) {
        detectedOldDomain = urlMatch[1].toLowerCase();
      }

      const dbMatch = snippet.match(
        /(?:CREATE DATABASE (?:IF NOT EXISTS )?|USE |Database:\s*`?|Current Database:\s*`?)([a-zA-Z0-9_]+)/i
      );
      if (
        dbMatch &&
        dbMatch[1] &&
        !["information_schema", "mysql", "performance_schema", "sys"].includes(
          dbMatch[1].toLowerCase()
        )
      ) {
        detectedDbName = dbMatch[1];
      } else {
        const fileDbMatch = safeName.match(
          /([a-zA-Z0-9_]+db_[a-zA-Z0-9_]+|u\d+_[a-zA-Z0-9]+)/i
        );
        if (fileDbMatch && fileDbMatch[1]) {
          const candidate = fileDbMatch[1].replace(/^[a-zA-Z0-9_]+db_/i, "");
          if (candidate) detectedDbName = candidate;
        }
      }

      if (detectedDbName && !detectedDbUser) {
        detectedDbUser = detectedDbName;
      }
    }

    const ownerKey = auth.actor.role === "admin" ? "admin" : auth.actor.id;
    return NextResponse.json({
      ok: true,
      fileName: safeName,
      savedPath: `/opt/wpcloud/data/uploads/${ownerKey}/${safeName}`,
      chunkIndex,
      totalChunks,
      completed: isCompleted,
      detectedDbName,
      detectedDbUser,
      detectedDbPassword,
      detectedTablePrefix,
      detectedOldDomain,
    });
  } catch (err: unknown) {
    return errorJsonResponse(err, "Upload failed", 400);
  }
}
