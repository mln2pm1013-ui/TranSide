import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TranSide — 英中双向对照翻译编辑器",
  description:
    "逐句对齐的英中双向对照翻译编辑器。支持导入英文 .docx 与 UTF-8 .txt、就地双栏双向重译、多风格改写与双语错字检查。",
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
