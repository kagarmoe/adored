"use client";

import type { ReactNode } from "react";
import Image from "next/image";
import { Button } from "@/components/ui";
import { TierBadge } from "@/components/ui/TierBadge";
import {
  buildStanding,
  type CompareRoundResult,
  type SampleItem,
  type Tier,
  type TriageOutcome,
} from "./sampleData";

interface WelcomeStandingProps {
  comparisons: CompareRoundResult[];
  triage: Record<string, TriageOutcome>;
  onNext: () => void;
}

const HEADING_ID = "welcome-standing-heading";

export function WelcomeStanding({ comparisons, triage, onNext }: WelcomeStandingProps) {
  const standing = buildStanding(comparisons, triage);
  const loved = standing.ranked.filter((row) => row.tier !== "onward");
  const onward = standing.ranked.filter((row) => row.tier === "onward");
  const [hero, ...lovedRest] = loved;

  return (
    <section aria-labelledby={HEADING_ID} className="flex flex-col items-center text-center gap-6">
      <h1 id={HEADING_ID} className="font-display text-3xl sm:text-4xl text-ink">
        Your ranking so far
      </h1>
      <p className="max-w-md text-ink-soft">
        Your pair choices put the ones you love most in order.
      </p>

      {hero ? (
        <div className="flex flex-col items-center gap-2">
          <p className="text-sm font-semibold uppercase tracking-wide text-ink-soft">
            What you love most
          </p>
          <div className="relative w-48 h-48 rounded-card overflow-hidden bg-content-soft shadow-card">
            <Image src={hero.item.imageSrc} alt={hero.item.name} fill className="object-cover" unoptimized />
          </div>
          <p className="font-display text-xl text-ink">{hero.item.name}</p>
          <TierBadge tier={hero.tier} />
        </div>
      ) : (
        <p className="max-w-sm text-ink-soft">
          Nothing needs to rise yet. The pieces you stepped around are waiting below.
        </p>
      )}

      {lovedRest.length > 0 && (
        <ol className="flex flex-col gap-2 w-full max-w-sm">
          {lovedRest.map((row, index) => (
            <StandingRowItem
              key={row.item.id}
              item={row.item}
              tier={row.tier}
              rank={index + 2}
            />
          ))}
        </ol>
      )}

      {onward.length > 0 && (
        <StandingGroup
          label="Where these go next"
          caption="These are ready to move on — to a new home, or simply on from here."
        >
          {onward.map((row) => (
            <StandingRowItem key={row.item.id} item={row.item} tier={row.tier} />
          ))}
        </StandingGroup>
      )}

      {standing.setAside.length > 0 && (
        <StandingGroup label="Set aside — waiting, whenever you want them">
          {standing.setAside.map((item) => (
            <StandingRowItem key={item.id} item={item} />
          ))}
        </StandingGroup>
      )}

      {standing.deferred.length > 0 && (
        <StandingGroup label="Still deciding">
          {standing.deferred.map((item) => (
            <StandingRowItem key={item.id} item={item} />
          ))}
        </StandingGroup>
      )}

      {hero && <p className="font-display text-xl text-ink">What you love most is at the top.</p>}

      <Button size="lg" onClick={onNext}>
        Continue
      </Button>
    </section>
  );
}

function StandingGroup({
  label,
  caption,
  children,
}: {
  label: string;
  caption?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col items-center gap-2 w-full">
      <h3 className="font-display text-xl text-ink-soft">{label}</h3>
      {caption && <p className="text-sm text-ink-soft">{caption}</p>}
      <ol className="flex flex-col gap-2 w-full max-w-sm">{children}</ol>
    </section>
  );
}

function StandingRowItem({
  item,
  tier,
  rank,
}: {
  item: SampleItem;
  tier?: Tier;
  rank?: number;
}) {
  return (
    <li className="flex items-center gap-3 rounded-card p-2 bg-glass border border-rim">
      {rank && (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-content-soft text-sm font-semibold text-ink">
          {rank}
        </span>
      )}
      <span className="relative w-12 h-12 rounded-control overflow-hidden bg-content-soft shrink-0">
        <Image src={item.imageSrc} alt={item.name} fill className="object-cover" unoptimized />
      </span>
      <span className="flex-1 text-left text-ink">{item.name}</span>
      {tier && <TierBadge tier={tier} showLabel={false} />}
    </li>
  );
}
