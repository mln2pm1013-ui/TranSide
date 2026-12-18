import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://transide.vercel.app"),
  title: "TranSide — 英中双向对照翻译精修工作台",
  description:
    "逐句对齐的英中双向对照翻译编辑器。支持中/英文 .docx 与 UTF-8 .txt 导入导出、双栏就地双向重译、50 步局部撤销、术语表实时巡检、多风格改写、双语错字检查及五大厂商多模型 BYOK（Gemini / DeepSeek / OpenAI / Qwen / OpenRouter）。",
  keywords: [
    "TranSide",
    "bilingual translation editor",
    "英中对照翻译",
    "双语对照编辑器",
    "BYOK translation",
    "docx bilingual export",
    "Gemini",
    "DeepSeek",
  ],
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "TranSide — 英中双向对照翻译精修工作台",
    description:
      "逐句对齐、双栏直接编辑重译、50 步局部撤销、专业术语巡检与双语 Word (.docx) 导出，支持自带 Gemini / DeepSeek / OpenAI / Qwen / OpenRouter 密钥。",
    url: "https://transide.vercel.app",
    siteName: "TranSide",
    locale: "zh_CN",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "TranSide — 英中双向对照翻译精修工作台",
    description:
      "逐句对齐英中双向对照翻译编辑器，支持中英 .docx 导入导出、术语表实时巡检与多模型 BYOK。",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
