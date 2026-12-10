import type { BilingualDocument } from "./types";

/**
 * Clearly labeled built-in bilingual sample document so users can immediately
 * test layout, paragraph grouping, abbreviation handling (Dr., e.g., 3.14),
 * identical-sentence hover isolation by stable ID, and inline bidirectional editing
 * even before configuring GEMINI_API_KEY.
 */
export function createSampleDocument(): BilingualDocument {
  return {
    id: "sample-doc-v1",
    title: "示例文稿：跨语种精确协作指南",
    sourceLabel: "内置双语示例（可直接体验排版、高亮与编辑）",
    isSample: true,
    blocks: [
      {
        id: "sample-b1",
        type: "heading-1",
        pairs: [
          {
            id: "sample-b1-s1",
            en: "Precision Bilingual Editing in Scientific Practice",
            zh: "科研实践中的双语精准对照编辑",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
        ],
      },
      {
        id: "sample-b2",
        type: "paragraph",
        pairs: [
          {
            id: "sample-b2-s1",
            en: "Dr. Elena Vance reviewed the calibration log at 3.14 seconds after ignition, noting subtle thermal drift across primary sensors, e.g. thermocouples and optical probes.",
            zh: "埃琳娜·万斯博士在点火后 3.14 秒核查了校准日志，记录下热电偶与光学探针等主要传感器的细微热漂移。",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
          {
            id: "sample-b2-s2",
            en: "When translators inspect technical manuscripts side by side, keeping every sentence visually anchored prevents costly omissions across long revisions.",
            zh: "当译者并排审阅技术手稿时，让每一句原文与译文在视觉上严格对齐，能够避免长篇修订中代价高昂的漏译。",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
        ],
      },
      {
        id: "sample-b3",
        type: "heading-2",
        pairs: [
          {
            id: "sample-b3-s1",
            en: "Consistency Across Repeated Phrases",
            zh: "重复语句间的一致性校验",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
        ],
      },
      {
        id: "sample-b4",
        type: "paragraph",
        pairs: [
          {
            id: "sample-b4-s1",
            en: "Every detail matters.",
            zh: "每一个细节都至关重要。",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
          {
            id: "sample-b4-s2",
            en: "Click either the English or Chinese column directly to refine wording in place without breaking your reading flow.",
            zh: "直接点击左侧英文或右侧中文即可就地润色措辞，无需中断阅读节奏。",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
          {
            id: "sample-b4-s3",
            en: "Every detail matters.",
            zh: "每一处细节皆不容忽视。",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
        ],
      },
    ],
  };
}
