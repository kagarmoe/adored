import Script from "next/script";

// Production only: dev servers, preview deploys and e2e runs would otherwise
// count as visitors in the GA4 property shared with kimberlygarmoe.com.
export function GoogleAnalytics() {
  if (process.env.VERCEL_ENV !== "production") return null;

  return (
    <>
      <Script
        async
        src="https://www.googletagmanager.com/gtm.js?id=GTM-WMQCM997"
        strategy="afterInteractive"
      />
      <Script id="google-analytics" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
        `}
      </Script>
    </>
  );
}
