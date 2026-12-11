import type { Route } from "./+types/privacy";
import { policyCopy, SITE } from "@gamesnews/site";
import copyZh from "@gamesnews/site/pages/privacy.md?raw";
import copyEn from "@gamesnews/site/pages/privacy.en.md?raw";
import { edgeTtl } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageMeta, titled } from "../lib/seo";
import { prepareCopy } from "../lib/site-copy";
import { CopyPage, LegalFooterLinks } from "../features/copy/CopyPage";
import type { Screen } from "../components/shell/screens";

export const handle: Screen = { tab: "me" };

const PRIVACY_ZH = prepareCopy(copyZh);
const PRIVACY_EN = prepareCopy(copyEn);

export function headers() {
  return edgeTtl(300);
}

export function meta({ matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const policy = policyCopy(lang);
  return pageMeta({ lang, title: t(lang, "Privacy Notice", "隐私说明"), description: policy.privacy.description, path: "/privacy", image: "/og/pages/privacy.png" });
}

export default function PrivacyPage() {
  const lang = useLang();
  const policy = policyCopy(lang);
  const active = lang === "en" ? PRIVACY_EN : PRIVACY_ZH;
  const pageTitle = t(lang, "Privacy Notice", "隐私说明");
  useDocumentTitle(titled(pageTitle, lang));
  const version = active.doc.meta["Version"] ?? active.doc.meta["版本"] ?? "";
  const effective = active.doc.meta["Effective Date"] ?? active.doc.meta["生效日期"] ?? "";
  return (
    <CopyPage
      doc={active.doc}
      rendered={active.rendered}
      eyebrow={SITE.name}
      footer={<LegalFooterLinks links={[{ to: "/terms", label: policy.terms.name }, { to: "/feedback", label: t(lang, "Feedback", "反馈页") }]} note={`${pageTitle} ${version} · ${effective}`} />}
    />
  );
}
