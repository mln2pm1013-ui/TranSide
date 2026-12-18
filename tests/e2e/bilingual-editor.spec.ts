import { expect, test } from "@playwright/test";
import { buildDocxBytes } from "../../src/lib/docxBuilder";

test.describe("TranSide 英中双向对照翻译编辑器 E2E 验证", () => {
  test("1. 未配置密钥时正常打开双语示例与配置提示，桌面等宽双栏、手机上下排列，上传旧版 .doc 提示另存为 .docx", async ({
    page,
  }) => {
    await page.goto("/");

    // Clearly marked sample document + missing API key banner
    await expect(page.getByTestId("sample-doc-badge")).toHaveText("双语示例文档");
    await expect(page.getByTestId("api-config-banner")).toContainText(
      "GEMINI_API_KEY"
    );

    // Desktop equal-width columns check
    const enBox = await page
      .getByTestId("cell-sample-b2-s1-en")
      .boundingBox();
    const zhBox = await page
      .getByTestId("cell-sample-b2-s1-zh")
      .boundingBox();
    expect(enBox).not.toBeNull();
    expect(zhBox).not.toBeNull();
    expect(Math.abs(enBox!.width - zhBox!.width)).toBeLessThanOrEqual(3);
    // Same row top alignment on desktop
    expect(Math.abs(enBox!.y - zhBox!.y)).toBeLessThanOrEqual(2);
    // Equal stretched row height
    expect(Math.abs(enBox!.height - zhBox!.height)).toBeLessThanOrEqual(2);

    // Mobile responsive layout: English & Chinese of same sentence stack top-to-bottom
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileEnBox = await page
      .getByTestId("cell-sample-b2-s1-en")
      .boundingBox();
    const mobileZhBox = await page
      .getByTestId("cell-sample-b2-s1-zh")
      .boundingBox();
    expect(mobileEnBox!.y).toBeLessThan(mobileZhBox!.y);
    await page.setViewportSize({ width: 1280, height: 860 });

    // Uploading legacy .doc prompts user to save as .docx
    await page.getByTestId("file-upload-input").setInputFiles({
      name: "legacy-manuscript.doc",
      mimeType: "application/msword",
      buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    });
    await expect(page.getByTestId("import-error-banner")).toContainText(
      "另存为 .docx"
    );

    // Triggering real server translation without GEMINI_API_KEY surfaces clear config hint & retry button
    const firstEnInput = page.getByTestId("input-sample-b4-s1-en");
    await firstEnInput.fill("Every detail counts.");
    await expect(page.getByTestId("retry-btn-sample-b4-s1")).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByTestId("pair-status-sample-b4-s1")).toContainText(
      "GEMINI_API_KEY"
    );
  });

  test("2. 上传多段文字 .docx 与粘贴多段英文，两种入口均得到逐句对齐的双栏内容（含 Dr./e.g./3.14 分句与分批翻译进度）", async ({
    page,
  }) => {
    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/translate", async (route) => {
      const req = route.request().postDataJSON() as { text: string };
      // Slight stagger so progressive batch translation visibly renders sentence by sentence
      await new Promise((r) => setTimeout(r, 90));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          translation: `【译】${req.text}`,
        }),
      });
    });

    await page.goto("/");

    // Entry A: Upload multi-paragraph .docx with headings and abbreviations
    const docxBytes = await buildDocxBytes([
      { type: "heading-1", text: "1. Sensor Calibration Protocol" },
      {
        type: "paragraph",
        text: "Dr. Lin calibrated the probe at 3.14 volts, e.g. under vacuum conditions. Measurements stayed repeatable.",
      },
      {
        type: "paragraph",
        text: "Second paragraph begins here. All channels converged.",
      },
    ]);

    await page.getByTestId("file-upload-input").setInputFiles({
      name: "calibration.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      buffer: Buffer.from(docxBytes),
    });

    // Heading + 2 paragraphs => 3 blocks, 1 + 2 + 2 = 5 aligned sentence pairs
    const docxRows = page.locator(".sentence-pair-row");
    await expect(docxRows).toHaveCount(5);

    // Verify heading block type preserved
    const blocks = page.locator(".paragraph-block");
    await expect(blocks).toHaveCount(3);
    await expect(blocks.nth(0)).toHaveAttribute("data-block-type", "heading-1");

    // Wait for progressive batch translations to complete on all 5 sentences
    await expect(docxRows.nth(1).locator("textarea").nth(0)).toHaveValue(
      "Dr. Lin calibrated the probe at 3.14 volts, e.g. under vacuum conditions."
    );
    await expect(docxRows.nth(1).locator("textarea").nth(1)).toHaveValue(
      "【译】Dr. Lin calibrated the probe at 3.14 volts, e.g. under vacuum conditions."
    );
    await expect(docxRows.nth(4).locator("textarea").nth(1)).toHaveValue(
      "【译】All channels converged."
    );

    // Entry B: Paste multi-paragraph English text
    await page.getByTestId("paste-english-btn").click();
    await page
      .getByTestId("paste-english-input")
      .fill(
        "Field Summary\nDr. Smith checked 3.14 samples, e.g. basalt cores. Quality passed.\n\nArchive complete."
      );
    await page.getByTestId("start-paste-translate-btn").click();

    await expect(page.locator(".paragraph-block")).toHaveCount(3);
    await expect(page.locator(".sentence-pair-row")).toHaveCount(4);
    await expect(
      page.locator(".sentence-pair-row").nth(1).locator("textarea").nth(1)
    ).toHaveValue(
      "【译】Dr. Smith checked 3.14 samples, e.g. basalt cores."
    );
    await expect(
      page.locator(".sentence-pair-row").nth(3).locator("textarea").nth(1)
    ).toHaveValue("【译】Archive complete.");
  });

  test("3. 同一段里放两句完全相同的英文：移入第二句时只有第二对英中句子高亮，从右侧移入与点击编辑也严格按 ID 对应", async ({
    page,
  }) => {
    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });
    await page.route("**/api/translate", async (route) => {
      const req = route.request().postDataJSON() as { text: string };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ translation: `译：${req.text}` }),
      });
    });

    await page.goto("/");

    // Paste a single paragraph containing two 100% identical English sentences
    await page.getByTestId("paste-english-btn").click();
    await page
      .getByTestId("paste-english-input")
      .fill(
        "Precision matters most. Context bridges every gap. Precision matters most."
      );
    await page.getByTestId("start-paste-translate-btn").click();

    const rows = page.locator(".sentence-pair-row");
    await expect(rows).toHaveCount(3);

    const firstIdenticalRow = rows.nth(0);
    const middleRow = rows.nth(1);
    const secondIdenticalRow = rows.nth(2);

    await expect(firstIdenticalRow.locator("textarea").nth(0)).toHaveValue(
      "Precision matters most."
    );
    await expect(secondIdenticalRow.locator("textarea").nth(0)).toHaveValue(
      "Precision matters most."
    );

    // Distinct pair IDs assigned
    const id1 = await firstIdenticalRow.getAttribute("data-pair-id");
    const id3 = await secondIdenticalRow.getAttribute("data-pair-id");
    expect(id1).not.toEqual(id3);

    // Hover English side of the SECOND identical sentence -> ONLY secondIdenticalRow highlights!
    await secondIdenticalRow.locator(".sentence-cell-en").hover();
    await expect(secondIdenticalRow).toHaveAttribute("data-hovered", "true");
    await expect(firstIdenticalRow).toHaveAttribute("data-hovered", "false");
    await expect(middleRow).toHaveAttribute("data-hovered", "false");

    // Hover Chinese side of the SECOND identical sentence -> ONLY secondIdenticalRow highlights!
    await secondIdenticalRow.locator(".sentence-cell-zh").hover();
    await expect(secondIdenticalRow).toHaveAttribute("data-hovered", "true");
    await expect(firstIdenticalRow).toHaveAttribute("data-hovered", "false");

    // Click into SECOND identical sentence -> continuous active highlight during editing only on secondIdenticalRow
    await secondIdenticalRow.locator("textarea").nth(0).click();
    await expect(secondIdenticalRow).toHaveAttribute("data-active", "true");
    await expect(firstIdenticalRow).toHaveAttribute("data-active", "false");
  });

  test("4. 改一句英文，再改另一句中文，两次都只更新各自的对应句且不触发反向死循环", async ({
    page,
  }) => {
    const translateCalls: Array<{
      text: string;
      sourceLang: string;
      targetLang: string;
    }> = [];

    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/translate", async (route) => {
      const body = route.request().postDataJSON() as {
        text: string;
        sourceLang: string;
        targetLang: string;
      };
      translateCalls.push(body);
      const out =
        body.targetLang === "zh"
          ? `【新中译】${body.text}`
          : `[New EN] ${body.text}`;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ translation: out }),
      });
    });

    await page.goto("/");

    const untouchedEnBefore = await page
      .getByTestId("input-sample-b2-s2-en")
      .inputValue();
    const untouchedZhBefore = await page
      .getByTestId("input-sample-b2-s2-zh")
      .inputValue();

    // 1) Edit English on sample-b4-s1
    const pair1En = page.getByTestId("input-sample-b4-s1-en");
    const pair1Zh = page.getByTestId("input-sample-b4-s1-zh");
    await pair1En.click();
    await pair1En.fill("Every microsecond matters in telemetry.");

    await expect(pair1Zh).toHaveValue(
      "【新中译】Every microsecond matters in telemetry."
    );
    await expect(pair1En).toHaveValue(
      "Every microsecond matters in telemetry."
    );

    // 2) Edit Chinese on sample-b4-s3
    const pair3En = page.getByTestId("input-sample-b4-s3-en");
    const pair3Zh = page.getByTestId("input-sample-b4-s3-zh");
    await pair3Zh.click();
    await pair3Zh.fill("所有核心参数均已核实。");

    await expect(pair3En).toHaveValue("[New EN] 所有核心参数均已核实。");
    await expect(pair3Zh).toHaveValue("所有核心参数均已核实。");

    // Verify untouched row stayed 100% unchanged and exactly 2 requests were sent (no programmatic bounce!)
    await expect(page.getByTestId("input-sample-b2-s2-en")).toHaveValue(
      untouchedEnBefore
    );
    await expect(page.getByTestId("input-sample-b2-s2-zh")).toHaveValue(
      untouchedZhBefore
    );
    await page.waitForTimeout(900);
    expect(translateCalls).toHaveLength(2);
  });

  test("5. 模拟网络慢与请求乱序、中文输入法选字期间不提前请求、翻译未返回时手改另一侧触发冲突保留双边选项", async ({
    page,
  }) => {
    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    // Controlled deferred responses queue
    const pendingRequests: Array<{
      text: string;
      targetLang: string;
      resolve: (translation: string) => void;
    }> = [];

    await page.route("**/api/translate", async (route) => {
      const body = route.request().postDataJSON() as {
        text: string;
        targetLang: string;
      };
      const translation = await new Promise<string>((resolve) => {
        pendingRequests.push({
          text: body.text,
          targetLang: body.targetLang,
          resolve,
        });
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ translation }),
      });
    });

    await page.goto("/");

    // --- Part A: Chinese IME composition must NOT trigger translation until compositionend + 700ms ---
    const imeZhInput = page.getByTestId("input-sample-b4-s1-zh");
    await imeZhInput.focus();
    await imeZhInput.dispatchEvent("compositionstart");
    await imeZhInput.evaluate((el: HTMLTextAreaElement) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )!.set!;
      setter.call(el, "每一个细节都至关重要 nihao");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Wait 950ms (> 700ms debounce) during IME candidate selection -> MUST still have 0 requests!
    await page.waitForTimeout(950);
    expect(pendingRequests).toHaveLength(0);

    // Commit candidate onto screen via compositionend
    await imeZhInput.evaluate((el: HTMLTextAreaElement) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )!.set!;
      setter.call(el, "每一个细节都极其关键。");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "极其关键。" }));
    });

    // Immediately after compositionend (200ms), still debouncing -> 0 requests
    await page.waitForTimeout(200);
    expect(pendingRequests).toHaveLength(0);

    // After 700ms post-compositionend, request fires!
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(1);
    pendingRequests.shift()!.resolve("Every detail is critically important.");
    await expect(page.getByTestId("input-sample-b4-s1-en")).toHaveValue(
      "Every detail is critically important."
    );

    // --- Part B: 3 consecutive edits where 3rd finishes first and 1st finishes last ---
    const raceEn = page.getByTestId("input-sample-b4-s2-en");
    const raceZh = page.getByTestId("input-sample-b4-s2-zh");
    const oldZhBeforeTranslating = await raceZh.inputValue();

    await raceEn.fill("First draft sentence.");
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(1);
    // While translating, old Chinese text remains visible and "翻译中" is shown
    await expect(raceZh).toHaveValue(oldZhBeforeTranslating);
    await expect(page.getByTestId("pair-status-sample-b4-s2")).toContainText(
      "翻译中"
    );

    await raceEn.fill("Second draft sentence.");
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(2);

    await raceEn.fill("Third final sentence.");
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(3);

    const [req1, req2, req3] = pendingRequests.splice(0, 3);
    // Out-of-order completion: req3 returns first, req1 returns LAST!
    req3.resolve("第三次最新修改对应的译文。");
    await expect(raceZh).toHaveValue("第三次最新修改对应的译文。");

    req2.resolve("第二次过时译文（不应显示）。");
    req1.resolve("第一次最后才返回的旧译文（绝不能覆盖）。");
    await page.waitForTimeout(200);
    await expect(raceZh).toHaveValue("第三次最新修改对应的译文。");

    // --- Part C: Before translation returns, user manually edits the OTHER side -> conflict protection ---
    const conflictEn = page.getByTestId("input-sample-b4-s3-en");
    const conflictZh = page.getByTestId("input-sample-b4-s3-zh");

    await conflictEn.fill("Updated English before slow response.");
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(1);
    const slowEnToZh = pendingRequests.shift()!;

    // User manually types on Chinese side BEFORE slowEnToZh returns!
    await conflictZh.fill("用户手写修改的中文句子。");

    // Both conflict buttons must appear
    const resolveEnBtn = page.getByTestId("resolve-en-sample-b4-s3");
    const resolveZhBtn = page.getByTestId("resolve-zh-sample-b4-s3");
    await expect(resolveEnBtn).toBeVisible();
    await expect(resolveZhBtn).toBeVisible();

    // Slow response now arrives — must NOT overwrite handwritten Chinese!
    slowEnToZh.resolve("迟到的旧机器译文");
    await page.waitForTimeout(150);
    await expect(conflictZh).toHaveValue("用户手写修改的中文句子。");
    await expect(conflictEn).toHaveValue(
      "Updated English before slow response."
    );

    // User chooses "以中文为准重译"
    await resolveZhBtn.click();
    await expect
      .poll(() => pendingRequests.length, { timeout: 3000 })
      .toBe(1);
    pendingRequests.shift()!.resolve("Chinese sentence manually edited by user.");

    await expect(conflictEn).toHaveValue(
      "Chinese sentence manually edited by user."
    );
    await expect(conflictZh).toHaveValue("用户手写修改的中文句子。");
    await expect(resolveZhBtn).toHaveCount(0);
  });

  test("6. 取消改写时内容保持原样；接受改写或纠错后仅更新对应句；已手改的句子不套用旧纠错建议", async ({
    page,
  }) => {
    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/translate", async (route) => {
      const body = route.request().postDataJSON() as {
        text: string;
        targetLang: string;
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          translation:
            body.targetLang === "zh"
              ? `【同步译文】${body.text}`
              : `[Synced EN] ${body.text}`,
        }),
      });
    });

    await page.route("**/api/rewrite", async (route) => {
      const body = route.request().postDataJSON() as {
        style: string;
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          rewritten:
            body.style === "concise"
              ? "Every detail counts."
              : "Every technical detail holds decisive significance.",
        }),
      });
    });

    await page.route("**/api/check-typos", async (route) => {
      const body = route.request().postDataJSON() as {
        items: Array<{ pairId: string; en: string; zh: string }>;
      };
      const target1 = body.items.find((i) => i.pairId === "sample-b4-s2")!;
      const target2 = body.items.find((i) => i.pairId === "sample-b4-s3")!;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          issues: [
            {
              id: "issue-b4-s2",
              pairId: "sample-b4-s2",
              lang: "en",
              sourceSnapshot: target1.en,
              original: "wording",
              suggestion: "phrasing",
              reason: "用词精准度建议替换",
              startOffset: target1.en.indexOf("wording"),
              endOffset: target1.en.indexOf("wording") + "wording".length,
              status: "open",
            },
            {
              id: "issue-b4-s3",
              pairId: "sample-b4-s3",
              lang: "zh",
              sourceSnapshot: target2.zh,
              original: "每一处",
              suggestion: "每一个",
              reason: "量词搭配建议",
              startOffset: target2.zh.indexOf("每一处"),
              endOffset: target2.zh.indexOf("每一处") + "每一处".length,
              status: "open",
            },
          ],
        }),
      });
    });

    await page.goto("/");

    const b2s1EnBefore = await page
      .getByTestId("input-sample-b2-s1-en")
      .inputValue();
    const b4s1En = page.getByTestId("input-sample-b4-s1-en");
    const b4s1Zh = page.getByTestId("input-sample-b4-s1-zh");
    const origB4s1En = await b4s1En.inputValue();
    const origB4s1Zh = await b4s1Zh.inputValue();

    // 1) Select b4-s1 English, open Rewrite -> "更简洁", then CANCEL -> must stay untouched!
    await b4s1En.click();
    await page.getByTestId("rewrite-menu-btn").click();
    await page.getByTestId("rewrite-style-concise").click();

    await expect(page.getByTestId("rewrite-original-text")).toHaveText(
      origB4s1En
    );
    await expect(page.getByTestId("rewrite-suggested-text")).toHaveText(
      "Every detail counts."
    );
    await page.getByTestId("cancel-rewrite-btn").click();

    await expect(b4s1En).toHaveValue(origB4s1En);
    await expect(b4s1Zh).toHaveValue(origB4s1Zh);

    // 2) Open Rewrite -> "更正式", then ADOPT -> replaces b4-s1 English & updates b4-s1 Chinese only!
    await b4s1En.click();
    await page.getByTestId("rewrite-menu-btn").click();
    await page.getByTestId("rewrite-style-formal").click();
    await expect(page.getByTestId("rewrite-suggested-text")).toHaveText(
      "Every technical detail holds decisive significance."
    );
    await page.getByTestId("adopt-rewrite-btn").click();

    await expect(b4s1En).toHaveValue(
      "Every technical detail holds decisive significance."
    );
    await expect(b4s1Zh).toHaveValue(
      "【同步译文】Every technical detail holds decisive significance."
    );
    await expect(page.getByTestId("input-sample-b2-s1-en")).toHaveValue(
      b2s1EnBefore
    );

    // 3) Run Typo Check ("检查错字")
    await page.getByTestId("check-typos-btn").click();
    const mark1 = page.getByTestId("typo-mark-issue-b4-s2");
    const mark2 = page.getByTestId("typo-mark-issue-b4-s3");
    await expect(mark1).toBeVisible();
    await expect(mark2).toBeVisible();

    // Click mark1 -> view original, suggestion, reason -> click "替换" -> updates sentence & sync-translates opposite side!
    await mark1.click();
    await expect(page.getByTestId("typo-popover-issue-b4-s2")).toContainText(
      "wording"
    );
    await expect(page.getByTestId("typo-popover-issue-b4-s2")).toContainText(
      "phrasing"
    );
    await expect(page.getByTestId("typo-popover-issue-b4-s2")).toContainText(
      "用词精准度建议替换"
    );
    await page.getByTestId("typo-apply-issue-b4-s2").click();

    await expect(page.getByTestId("input-sample-b4-s2-en")).toHaveValue(
      /phrasing/
    );
    await expect(page.getByTestId("input-sample-b4-s2-zh")).toHaveValue(
      /【同步译文】/
    );

    // 4) On sample-b4-s3 (which has mark2), click unmarked text to edit sentence manually -> old typo suggestion disappears!
    await page.getByTestId("proofread-sample-b4-s3-zh").click({
      position: { x: 180, y: 16 },
    });
    const b4s3ZhInput = page.getByTestId("input-sample-b4-s3-zh");
    await b4s3ZhInput.fill("用户已经自行重写了这句中文。");
    await b4s3ZhInput.blur();

    // Old typo marker for sample-b4-s3 must no longer exist
    await expect(page.getByTestId("typo-mark-issue-b4-s3")).toHaveCount(0);
  });

  test("7. 快捷粘贴短文、恢复示例文稿、句内快捷改写操作栏、多格式导出菜单与实时字词统计", async ({
    page,
  }) => {
    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/translate", async (route) => {
      const req = route.request().postDataJSON() as { text: string };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ translation: `【译】${req.text}` }),
      });
    });

    await page.route("**/api/rewrite", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ rewritten: "Every detail truly matters." }),
      });
    });

    await page.goto("/");

    // Live footer stats render
    await expect(page.getByTestId("manuscript-footer")).toContainText("对齐句对 7 组");

    // Focused cell reveals <= 4 streamlined inline chips; clicking "改写 ▾" -> "更自然" opens inline comparison
    const s1En = page.getByTestId("input-sample-b4-s1-en");
    await s1En.click();
    const topChips = page
      .getByTestId("cell-sample-b4-s1-en")
      .locator(".cell-quick-bar > .cell-chip-btn, .cell-quick-bar > .cell-chip-anchor > .cell-chip-btn");
    await expect(topChips).toHaveCount(4);

    await page.getByTestId("cell-rewrite-btn-sample-b4-s1-en").click();
    await page.getByTestId("cell-rewrite-natural-sample-b4-s1-en").click();
    await expect(page.getByTestId("rewrite-suggested-text")).toHaveText(
      "Every detail truly matters."
    );
    await page.getByTestId("cancel-rewrite-btn").click();

    // Quick fill demo paste & restore sample workflow
    await page.getByTestId("paste-english-btn").click();
    await page.getByTestId("fill-demo-paste-btn").click();
    await page.getByTestId("start-paste-translate-btn").click();
    await expect(page.getByTestId("restore-sample-btn")).toBeVisible();

    await page.getByTestId("restore-sample-btn").click();
    await expect(page.getByTestId("sample-doc-badge")).toHaveText("双语示例文档");

    // Export dropdown opens cleanly with all export options (including pure English .docx & copy)
    await page.getByTestId("export-menu-btn").click();
    await expect(page.getByTestId("export-download-bilingual-docx")).toBeVisible();
    await expect(page.getByTestId("export-download-zh-docx")).toBeVisible();
    await expect(page.getByTestId("export-download-en-docx")).toBeVisible();
    await expect(page.getByTestId("export-copy-zh")).toBeVisible();
    await expect(page.getByTestId("export-copy-en")).toBeVisible();
    await expect(page.getByTestId("export-copy-bilingual")).toBeVisible();
    await expect(page.getByTestId("export-download-md")).toBeVisible();
    await expect(page.getByTestId("export-download-txt")).toBeVisible();
  });

  test("8. 客定 API (BYOK) 密钥连接测试与请求头透传、专业术语表锁定、全文搜索筛选、句对插入/合并与双语 .docx 导出", async ({
    page,
  }) => {
    let capturedHeaders: Record<string, string> = {};
    let capturedPayload: Record<string, unknown> = {};

    await page.route("**/api/verify-key", async (route) => {
      const headers = route.request().headers();
      if (headers["x-user-gemini-key"] === "AIzaSy-UserCustomKey-Test") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            model: headers["x-user-gemini-model"] || "gemini-2.5-flash",
          }),
        });
      } else {
        await route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: "密钥无效" }),
        });
      }
    });

    await page.route("**/api/translate", async (route) => {
      capturedHeaders = route.request().headers();
      capturedPayload = route.request().postDataJSON() as Record<
        string,
        unknown
      >;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          translation: "已按客定密钥与标定日志术语完成翻译。",
        }),
      });
    });

    await page.goto("/");

    // 1) Configure BYOK custom API key, domain preset, and custom instruction
    await page.getByTestId("api-settings-btn").click();
    await expect(page.getByTestId("api-settings-modal")).toBeVisible();
    await page
      .getByTestId("byok-api-key-input")
      .fill("AIzaSy-UserCustomKey-Test");
    await page.getByTestId("domain-preset-academic").click();
    await page
      .getByTestId("custom-instruction-input")
      .fill("人名保留原文不音译");

    await page.getByTestId("verify-byok-btn").click();
    await expect(page.getByTestId("verify-key-feedback")).toContainText(
      "连接成功"
    );
    await page.getByTestId("save-byok-btn").click();

    // Missing-key banner automatically hides when BYOK key is active!
    await expect(page.getByTestId("api-config-banner")).toHaveCount(0);
    await expect(page.getByTestId("api-settings-btn")).toContainText(
      "客定 API (已启用)"
    );

    // 2) Add locked terminology in Glossary Drawer
    await page.getByTestId("glossary-btn").click();
    await page.getByTestId("glossary-en-input").fill("calibration log");
    await page.getByTestId("glossary-zh-input").fill("标定日志");
    await page.getByTestId("glossary-add-btn").click();
    await expect(page.getByTestId("glossary-tags-list")).toContainText(
      "calibration log"
    );

    // Trigger a translation and verify BYOK header + glossary + academic domain preset are sent!
    const targetEn = page.getByTestId("input-sample-b2-s1-en");
    await targetEn.fill("Dr. Vance inspected the calibration log.");
    await expect(page.getByTestId("input-sample-b2-s1-zh")).toHaveValue(
      "已按客定密钥与标定日志术语完成翻译。"
    );
    expect(capturedHeaders["x-user-gemini-key"]).toBe(
      "AIzaSy-UserCustomKey-Test"
    );
    expect(capturedPayload.domainPreset).toBe("academic");
    expect(capturedPayload.customInstruction).toBe("人名保留原文不音译");
    expect(capturedPayload.glossary).toEqual([
      { en: "calibration log", zh: "标定日志" },
    ]);

    // 3) Live bilingual search filter
    await page.getByTestId("toggle-search-btn").click();
    await page.getByTestId("search-pairs-input").fill("Every detail");
    await expect(page.getByTestId("search-filter-strip")).toContainText(
      "显示 2 / 7 句"
    );
    await page.getByTestId("toggle-search-btn").click();

    // 4) Structural editing via [⋯] overflow menu: Merge sample-b4-s1 with sample-b4-s2 (7 -> 6), then insert (+插句 -> 7)
    await page.getByTestId("input-sample-b4-s1-en").click();
    await page.getByTestId("cell-more-btn-sample-b4-s1-en").click();
    await page.getByTestId("merge-next-sample-b4-s1-en").click();
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 6 组"
    );

    await page.getByTestId("input-sample-b4-s1-en").click();
    await page.getByTestId("cell-more-btn-sample-b4-s1-en").click();
    await page.getByTestId("insert-after-sample-b4-s1-en").click();
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 7 组"
    );

    // 5) Export bilingual Word .docx download
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-menu-btn").click();
    await page.getByTestId("export-download-bilingual-docx").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("双语对照.docx");
  });

  test("9. 中文粘贴自动中译英、分批暂停/继续、静默草稿恢复、标题原地重命名与纯英文 .docx 导出", async ({
    page,
  }) => {
    let translateRequestCount = 0;

    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: true, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/translate", async (route) => {
      translateRequestCount += 1;
      const body = route.request().postDataJSON() as {
        text: string;
        sourceLang: string;
        targetLang: string;
      };
      // Stagger batch requests so pause/reload can intercept mid-flight cleanly
      await new Promise((r) => setTimeout(r, 220));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          translation:
            body.targetLang === "en"
              ? `[EN] ${body.text}`
              : `【译】${body.text}`,
        }),
      });
    });

    await page.goto("/");

    // 1) Open bidirectional paste drawer, fill Chinese sample -> auto-detects "中文 → 英文"
    await page.getByTestId("paste-english-btn").click();
    await page.getByTestId("fill-demo-zh-paste-btn").click();
    await expect(page.getByTestId("paste-direction-toggle")).toContainText(
      "中文 → 英文"
    );
    await page.getByTestId("start-paste-translate-btn").click();

    // 5 Chinese sentences split across heading + 2 paragraphs
    const rows = page.locator(".sentence-pair-row");
    await expect(rows).toHaveCount(5);

    // 2) Pause batch translation mid-queue
    await expect(page.getByTestId("pause-batch-btn")).toBeVisible();
    await page.getByTestId("pause-batch-btn").click();
    await expect(page.getByTestId("resume-batch-btn")).toBeVisible();

    // 3) Inline rename document title
    await page.getByTestId("doc-title-badge").click();
    await page.getByTestId("doc-title-input").fill("低温传感标定正式稿");
    await page.getByTestId("doc-title-input").press("Enter");
    await expect(page.getByTestId("doc-title-badge")).toContainText(
      "低温传感标定正式稿"
    );

    // Wait for 1000ms auto-save debounce to persist draft to localStorage
    await expect(page.getByTestId("doc-meta-summary")).toContainText(
      "已自动保存",
      { timeout: 3500 }
    );

    // 4) Reload page -> 0-click silent draft restoration in safe PAUSED state (no automatic requests fired on reload!)
    await new Promise((r) => setTimeout(r, 300));
    const countBeforeReload = translateRequestCount;
    await page.reload();

    await expect(page.getByTestId("doc-title-badge")).toContainText(
      "低温传感标定正式稿"
    );
    await expect(page.getByTestId("resume-batch-btn")).toBeVisible();
    await page.waitForTimeout(300);
    expect(translateRequestCount).toBe(countBeforeReload);

    // 5) Click "继续翻译" -> remaining zh-to-en sentences populate left English column!
    await page.getByTestId("resume-batch-btn").click();
    await expect(rows.nth(4).locator("textarea").nth(0)).toHaveValue(
      "[EN] 双语逐句对齐能在定稿前消除细微歧义。",
      { timeout: 6000 }
    );

    // 6) Export pure English Word .docx using renamed document title
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-menu-btn").click();
    await page.getByTestId("export-download-en-docx").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(
      "低温传感标定正式稿-纯英文文稿.docx"
    );
  });

  test("10. 句尾无光标智能拆句、Ctrl+Z 补丁撤销/重做、删除句对悬浮 Toast 撤销、批量 TSV 术语巡检与多模型 OpenRouter 预设", async ({
    page,
  }) => {
    let verifyHeaders: Record<string, string> = {};

    await page.route("**/api/status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ configured: false, model: "gemini-2.5-flash" }),
      });
    });

    await page.route("**/api/verify-key", async (route) => {
      verifyHeaders = route.request().headers();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          model: verifyHeaders["x-user-model"] || "deepseek/deepseek-chat",
          provider: verifyHeaders["x-user-llm-provider"],
        }),
      });
    });

    await page.goto("/");

    // 1) Tab key moves directly from EN textarea to ZH textarea (zero focus trap on .cell-quick-bar!)
    const s1En = page.getByTestId("input-sample-b4-s1-en");
    const s1Zh = page.getByTestId("input-sample-b4-s1-zh");
    const s2Zh = page.getByTestId("input-sample-b4-s2-zh");
    await s1En.click();
    await page.keyboard.press("Tab");
    await expect(s1Zh).toBeFocused();

    // 2) Alt + ArrowDown jumps directly down to same-language cell in next row
    await page.keyboard.press("Alt+ArrowDown");
    await expect(s2Zh).toBeFocused();

    // 3) Smart sentence split when cursor is at sentence end + pure-visitor zero-error split + Ctrl+Z / Ctrl+Shift+Z
    const longEn = page.getByTestId("input-sample-b2-s1-en");
    await longEn.click();
    await page.getByTestId("split-pair-sample-b2-s1-en").click();
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 8 组"
    );

    // Undo via Ctrl+Z -> back to 7 pairs; Redo via Ctrl+Shift+Z -> 8 pairs; Undo -> 7 pairs
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 7 组"
    );
    await page.keyboard.press("Control+Shift+Z");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 8 组"
    );
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 7 组"
    );

    // 4) Non-empty sentence delete via [⋯] -> hover-pausable Toast [撤销] restores sentence immediately
    await s1En.click();
    await page.getByTestId("cell-more-btn-sample-b4-s1-en").click();
    await page.getByTestId("delete-pair-sample-b4-s1-en").click();
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 6 组"
    );
    await page.getByTestId("toast-pill").hover();
    await page.getByTestId("toast-undo-btn").click();
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 7 组"
    );
    await expect(page.getByTestId("input-sample-b4-s1-en")).toHaveValue(
      "Every detail matters."
    );

    // 5) Bulk TSV glossary paste -> live mismatch hint on sample-b2-s1 -> auto-disappears when user edits Chinese to match!
    await page.getByTestId("glossary-btn").click();
    await page.getByTestId("toggle-bulk-glossary-btn").click();
    await page
      .getByTestId("bulk-glossary-textarea")
      .fill("English\tChinese\ncalibration log\t标定日志\nC++\tC++语言");
    await page.getByTestId("confirm-bulk-glossary-btn").click();

    const mismatchHint = page.getByTestId("glossary-hint-sample-b2-s1");
    await expect(mismatchHint).toBeVisible();
    await expect(mismatchHint).toContainText("calibration log → 标定日志");

    // Manually update "校准日志" -> "标定日志" in sample-b2-s1 Chinese cell -> mismatch hint vanishes immediately!
    const b2s1Zh = page.getByTestId("input-sample-b2-s1-zh");
    const oldZh = await b2s1Zh.inputValue();
    await b2s1Zh.fill(oldZh.replace("校准日志", "标定日志"));
    await expect(mismatchHint).toHaveCount(0);

    // 6) Multi-vendor BYOK modal: switch to OpenRouter preset (model with '/') and verify connection headers
    await page.getByTestId("api-settings-btn").click();
    await page.getByTestId("vendor-preset-openrouter").click();
    await page.getByTestId("byok-api-key-input").fill("sk-or-v1-test-key");
    await page.getByTestId("verify-byok-btn").click();
    await expect(page.getByTestId("verify-key-feedback")).toContainText(
      "连接成功"
    );
    expect(verifyHeaders["x-user-llm-provider"]).toBe("openai-compatible");
    expect(verifyHeaders["x-user-base-url"]).toBe(
      "https://openrouter.ai/api/v1"
    );
    expect(verifyHeaders["x-user-model"]).toBe("deepseek/deepseek-chat");
    expect(verifyHeaders["x-user-api-key"]).toBe("sk-or-v1-test-key");
  });

  test("11. 安全响应头 (CSP/防嵌套)、零外网字体请求、弹窗焦点恢复及纯键盘插句/拆句快捷键", async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    const cspErrors: string[] = [];

    page.on("request", (req) => {
      const url = req.url();
      if (!url.startsWith("http://127.0.0.1") && !url.startsWith("data:") && !url.startsWith("blob:")) {
        externalRequests.push(url);
      }
    });

    page.on("console", (msg) => {
      if (
        msg.type() === "error" &&
        msg.text().toLowerCase().includes("content security policy")
      ) {
        cspErrors.push(msg.text());
      }
    });

    const response = await page.goto("/");
    expect(response).not.toBeNull();

    // 1) Verify strict HTTP security headers
    const headers = response!.headers();
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["content-security-policy"]).toContain("connect-src 'self'");
    expect(headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'"
    );

    // 2) Zero external Google Fonts or third-party requests & zero CSP errors
    expect(externalRequests).toEqual([]);
    expect(cspErrors).toEqual([]);

    // 3) WCAG dialog focus management: open modal -> focuses key input; Escape -> restores focus to trigger button
    const apiBtn = page.getByTestId("api-settings-btn");
    await apiBtn.focus();
    await apiBtn.click();
    await expect(page.getByTestId("byok-api-key-input")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("api-settings-modal")).toHaveCount(0);
    await expect(apiBtn).toBeFocused();

    // 4) Keyboard-only structural editing: Ctrl+Shift+S splits long sentence (7 -> 8), Alt+Enter inserts row (8 -> 9)
    await page.getByTestId("input-sample-b2-s1-en").click();
    await page.keyboard.press("Control+Shift+S");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 8 组"
    );

    await page.keyboard.press("Alt+Enter");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 9 组"
    );

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("manuscript-footer")).toContainText(
      "对齐句对 7 组"
    );
  });
});
