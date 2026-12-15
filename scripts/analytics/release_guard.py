"""Cloud Build only. Compare the effective revision before and after promotion."""
import hashlib
import json
import re
import subprocess
import sys
from urllib.request import urlopen
from pathlib import Path

GATES = ("ANALYTICS_PRIVACY_PAUSE", "ANONYMOUS_ANALYTICS_ENABLED",
         "ANALYTICS_DELIVERY_TARGET", "ANALYTICS_PRODUCTION_START_AT",
         "OPENAI_ADS_CAPI_DELIVERY_ENABLED", "OPENAI_ADS_CAPI_START_AT",
         "DIRECT_PAYMENTS_ENABLED", "NEXT_PUBLIC_BASE_URL",
         "ANALYTICS_SCHEDULER_SERVICE_ACCOUNT", "NEXT_PUBLIC_GA_MEASUREMENT_ID",
         "GROWTH_MEASUREMENT_V2_ENABLED")


def require(ok):
    if not ok:
        raise SystemExit("Analytics release guard rejected a missing or changed setting, binding or revision")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def settings(spec):
    require(len(spec["containers"]) == 1)
    env = {item["name"]: item for item in spec["containers"][0].get("env", [])}
    require(all(k in env for k in GATES[:6]))
    require(all(env.get(k, {}).get("valueFrom") for k in
                ("GOOGLE_ANALYTICS_API_SECRET", "OPENAI_ADS_CAPI_KEY")))
    return digest([spec.get("serviceAccountName"), spec.get("volumes", []),
                   {k: v for k, v in env.items() if k in GATES or "valueFrom" in v}])


def check_health(traffic, ready, sha):
    tags = [t for t in traffic if t.get("tag") == "release-check"]
    require(len(tags) == 1 and tags[0].get("revisionName") == ready and not tags[0].get("percent"))
    origin = tags[0].get("url", "")
    require(re.fullmatch(r"https://[a-z0-9.-]+\.run\.app", origin))
    url = origin + "/api/health"
    with urlopen(url, timeout=60) as response:
        require(response.geturl() == url and response.status == 200)
        health = json.load(response)
    require(health.get("status") == "healthy" and health.get("database") == "connected"
            and health.get("gitSha") == sha)


def main(mode, service, region, project, sha):
    require(re.fullmatch("[0-9a-f]{7,40}", sha))
    path = Path("/workspace/analytics-release.json")

    def cloud(*args):
        return json.loads(subprocess.check_output(
            ["gcloud", "run", *args, "--region", region, "--project", project,
             "--quiet", "--format=json"]))

    def status():
        data = cloud("services", "describe", service)
        require(str(data["metadata"]["generation"]) == str(data["status"]["observedGeneration"]))
        traffic = [t for t in data["status"]["traffic"] if t.get("percent")]
        require(len(traffic) == 1 and traffic[0]["percent"] == 100)
        return (traffic[0]["revisionName"], data["status"]["latestReadyRevisionName"],
                settings(data["spec"]["template"]["spec"]))

    live, ready, template = status()
    current = cloud("revisions", "describe", live)
    require(settings(current["spec"]) == template)
    baseline = dict(live=live, settings=template, image=current["status"]["imageDigest"])
    if mode == "before":
        require(live == ready)
        path.write_text(json.dumps(baseline))
        return
    require(baseline == json.loads(path.read_text()))
    if mode == "check":
        require(ready == live)
        return
    require(mode == "promote" and ready != live)
    candidate = cloud("revisions", "describe", ready)
    require(settings(candidate["spec"]) == template)
    require(candidate["metadata"]["labels"]["git-sha"] == sha)
    require(any(e.get("name") == "APP_GIT_SHA" and e.get("value") == sha
                for e in candidate["spec"]["containers"][0]["env"]))
    require(candidate["status"]["imageDigest"])
    check_health(cloud("services", "describe", service)["status"]["traffic"], ready, sha)
    require(status() == (live, ready, template))
    cloud("services", "update-traffic", service, "--to-revisions", ready + "=100")
    require(status() == (ready, ready, template))
    require(settings(cloud("revisions", "describe", ready)["spec"]) == template)


if __name__ == "__main__":
    main(*sys.argv[1:])
