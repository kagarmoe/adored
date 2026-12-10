import { useEffect, useState } from "react";
import {
  useDataChanges,
  useMethodRun,
  useRequest,
  useSwamp,
  useWorkflowRun,
} from "@swamp-club/app-sdk/react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  toast,
} from "@swamp-club/ui";
import {
  countOtherUsers,
  DEFAULT_OWNER_EMAIL,
  extractLatestBySpec,
  filterUsers,
  formatRelativeDate,
  type DeploymentInfo,
  type LinkAudit,
  type QueryResultItem,
  type SiteCheck,
  type SignupSummary,
} from "./monitor/data.ts";

function Tile({
  label,
  value,
  sub,
}: {
  label: string;
  value: string | number;
  sub?: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-medium text-muted-foreground">
          {label}
        </CardTitle>
        <div className="text-2xl font-bold tabular-nums">{value}</div>
        {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
      </CardHeader>
    </Card>
  );
}

export function App() {
  const { app, connected } = useSwamp();
  const isLocal = app.local;
  const [onlyOthers, setOnlyOthers] = useState(true);
  const [search, setSearch] = useState("");

  const { data, refetch } = useRequest("data.query", {
    predicate:
      'modelName == "adored-monitor" || modelName == "adored-links" || modelName == "adored-deployments"',
  });

  const { version } = useDataChanges({
    behaviors: ["adored-monitor", "adored-links", "adored-deployments"],
  });
  useEffect(() => {
    if (version > 0) refetch();
  }, [version, refetch]);

  const method = useMethodRun();
  const workflow = useWorkflowRun();

  const results = (data?.data.results ?? []) as unknown as QueryResultItem[];
  const site = extractLatestBySpec<SiteCheck>(results, "adored-monitor", "siteCheck");
  const signups = extractLatestBySpec<SignupSummary>(
    results,
    "adored-monitor",
    "signupSummary",
  );
  const links = extractLatestBySpec<LinkAudit>(results, "adored-links", "audit");
  const deployment = extractLatestBySpec<DeploymentInfo>(
    results,
    "adored-deployments",
    "deployment",
  );

  const handleCheckSite = async () => {
    try {
      await method.run({
        modelIdOrName: "adored-monitor",
        methodName: "checkSite",
        inputs: {},
      });
      toast.success("Site check completed");
      refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Site check failed");
    }
  };

  const handleRunMonitor = async () => {
    try {
      await workflow.start({
        workflowIdOrName: "adored-monitor",
        inputs: {},
      });
      toast.success("Started adored-monitor workflow");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to start monitor");
    }
  };

  const siteStatus = site ? (site.ok ? "Up" : "Issue") : "–";
  const brokenLinks = links ? links.brokenCount : "–";
  const deployState = deployment?.readyState ?? "–";
  const otherUsersCount = signups ? countOtherUsers(signups.recentUsers) : null;
  const visibleUsers = signups
    ? filterUsers(signups.recentUsers, { onlyOthers, search })
    : [];

  return (
    <main className="flex flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold">{app.title}</h1>
          <p className="text-xs text-muted-foreground">
            https://adored.kimberlygarmoe.com/
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{connected ? "Connected" : "Reconnecting"}</Badge>
          <Button
            variant="outline"
            disabled={isLocal || method.running}
            onClick={handleCheckSite}
          >
            Check site
          </Button>
          <Button
            disabled={isLocal || workflow.run?.status === "running"}
            onClick={handleRunMonitor}
          >
            Run full monitor
          </Button>
        </div>
      </header>

      {isLocal ? (
        <p className="text-xs text-muted-foreground">
          Actions are disabled in the local dashboard. Run{" "}
          <code>swamp workflow run adored-monitor</code> or open via{" "}
          <code>swamp serve --dashboard</code> to trigger live checks.
        </p>
      ) : null}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile
          label="Live site"
          value={siteStatus}
          sub={site ? `${site.latencyMs}ms · ${formatRelativeDate(site.checkedAt)}` : "Not checked yet"}
        />
        <Tile
          label="Other users"
          value={otherUsersCount ?? "–"}
          sub={
            signups
              ? `${signups.totalUsers} total · ${signups.signupsLast7d} in 7d`
              : "Needs 1Password DB check"
          }
        />
        <Tile
          label="Collections / Items"
          value={
            signups ? `${signups.totalCollections} / ${signups.totalItems}` : "–"
          }
          sub={signups ? `Updated ${formatRelativeDate(signups.checkedAt)}` : undefined}
        />
        <Tile
          label="Deployment / Links"
          value={deployState}
          sub={`Broken links: ${brokenLinks}`}
        />
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Public endpoints</CardTitle>
        </CardHeader>
        <CardContent>
          {site?.endpoints.length ? (
            <div className="flex flex-col gap-2 text-sm">
              {site.endpoints.map((ep) => (
                <div
                  key={ep.path}
                  className="flex items-center justify-between border-b pb-1 last:border-b-0"
                >
                  <span className="font-mono">{ep.path}</span>
                  <div className="flex items-center gap-3 tabular-nums">
                    <span className="text-muted-foreground">{ep.latencyMs}ms</span>
                    <Badge variant={ep.ok ? "default" : "destructive"}>
                      {ep.status ?? "ERR"}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No endpoint probe recorded yet. Run{" "}
              <code>swamp behavior run adored-monitor checkSite</code>.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle>Users</CardTitle>
          {signups ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by name or email…"
                className="w-48"
              />
              <Button
                variant={onlyOthers ? "default" : "outline"}
                size="sm"
                onClick={() => setOnlyOthers((v) => !v)}
              >
                {onlyOthers
                  ? `Hiding ${DEFAULT_OWNER_EMAIL}`
                  : "Showing all users"}
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent>
          {signups ? (
            visibleUsers.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">Name</th>
                      <th className="py-2 pr-3 font-medium">Email</th>
                      <th className="py-2 pr-3 font-medium">Verified</th>
                      <th className="py-2 pr-3 font-medium">Collections</th>
                      <th className="py-2 font-medium">Signed up</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleUsers.map((u) => (
                      <tr key={u.id} className="border-b last:border-b-0">
                        <td className="py-2 pr-3">{u.name}</td>
                        <td className="py-2 pr-3 font-mono text-xs">{u.email}</td>
                        <td className="py-2 pr-3">
                          <Badge variant={u.emailVerified ? "default" : "secondary"}>
                            {u.emailVerified ? "Yes" : "No"}
                          </Badge>
                        </td>
                        <td className="py-2 pr-3 tabular-nums">{u.collectionCount}</td>
                        <td className="py-2 text-xs text-muted-foreground">
                          {formatRelativeDate(u.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {onlyOthers
                  ? `No users other than ${DEFAULT_OWNER_EMAIL} found.`
                  : "No matching users found."}
              </p>
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              No signup snapshot yet. Unlock 1Password (<code>op signin</code>) and run{" "}
              <code>swamp workflow run adored-monitor</code> to query production signups.
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
