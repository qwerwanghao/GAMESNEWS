import type { Route } from "./+types/terms";
import { policyCopy, SITE } from "@gamesnews/site";
import copyZh from "@gamesnews/site/pages/terms.md?raw";
import copyEn from "@gamesnews/site/pages/terms.en.md?raw";
import { edgeTtl } from "../lib/api.server";
import { metaLang, t, useDocumentTitle, useLang } from "../lib/i18n";
import { pageMeta, titled } from "../lib/seo";
import { prepareCopy } from "../lib/site-copy";
import { CopyPage, LegalFooterLinks } from "../features/copy/CopyPage";
import type { Screen } from "../components/shell/screens";
import { webModules } from "../site-modules";

export const handle: Screen = { tab: "me" };

const TERMS_ZH = prepareCopy(copyZh);
const TERMS_EN = prepareCopy(copyEn);

export function headers() {
  return edgeTtl(300);
}

export function meta({ matches, location }: Route.MetaArgs) {
  const lang = metaLang(matches, location);
  const terms = policyCopy(lang).terms;
  return pageMeta({ lang, title: terms.name, description: terms.description, path: "/terms", image: "/og/pages/terms.png" });
}

export default function TermsPage() {
  const lang = useLang();
  const terms = policyCopy(lang).terms;
  const active = lang === "en" ? TERMS_EN : TERMS_ZH;
  useDocumentTitle(titled(terms.name, lang));
  const version = active.doc.meta["Version"] ?? active.doc.meta["版本"] ?? "";
  const effective = active.doc.meta["Effective Date"] ?? active.doc.meta["生效日期"] ?? "";
  return (
    <CopyPage
      doc={active.doc}
      rendered={active.rendered}
      eyebrow={SITE.name}
      footer={
        <LegalFooterLinks
          links={[
            { to: "/privacy", label: t(lang, "Privacy Notice", "隐私说明") },
            { to: "/agent", label: t(lang, "Agent & API", "Agent 接入页") },
            ...webModules().flatMap((m) => m.termsLinks ?? []),
          ]}
          note={`${terms.name} ${version} · ${effective}`}
        />
      }
    />
  );
}
