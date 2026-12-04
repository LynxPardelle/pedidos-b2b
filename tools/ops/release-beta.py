"""Bootstrap or reconcile the two stacks from the exact successful push build of a lane.

Uses the active operator session for infrastructure changes. It does not grant GitHub
general IAM, DNS or CloudFront administration. Run at the repository root.
"""
import argparse
import json
import subprocess
import tempfile
import uuid
from pathlib import Path
import zipfile

import boto3
from botocore.exceptions import ClientError, WaiterError

def run(*args, capture=False):
    return subprocess.run(args, check=True, text=True, encoding="utf-8", capture_output=capture).stdout

def gh_json(path):
    return json.loads(run("gh", "api", path, capture=True))

def outputs(cf, name):
    return {o["OutputKey"]: o["OutputValue"] for o in cf.describe_stacks(StackName=name)["Stacks"][0]["Outputs"]}

def apply_template(cf, stack, packaged, params, stage, head):
    try:
        info = cf.describe_stacks(StackName=stack)["Stacks"][0]
        if info.get("RoleARN"):
            raise ValueError("Expected a stack without a persistent execution role")
        creating = False
    except ClientError as error:
        if error.response["Error"]["Code"] != "ValidationError" or "does not exist" not in str(error):
            raise
        creating = True
    change = cf.create_change_set(
        StackName=stack, ChangeSetType="CREATE" if creating else "UPDATE",
        ChangeSetName=f"beta-{head[:12]}-{uuid.uuid4().hex[:8]}",
        Description=f"CI revision {head}", TemplateBody=packaged.read_text(encoding="utf-8-sig"),
        Capabilities=["CAPABILITY_IAM"], Tags=[{"Key":"Product","Value":"SurtiRonda"},{"Key":"Stage","Value":stage}],
        Parameters=[{"ParameterKey":k,"ParameterValue":v} for k,v in params.items()])["Id"]
    try:
        cf.get_waiter("change_set_create_complete").wait(ChangeSetName=change, WaiterConfig={"Delay":3,"MaxAttempts":100})
    except WaiterError:
        result = cf.describe_change_set(ChangeSetName=change)
        reason = result.get("StatusReason", "")
        if "didn't contain changes" in reason or "No updates are to be performed" in reason:
            cf.delete_change_set(ChangeSetName=change)
            return
        raise
    pages = cf.get_paginator("describe_change_set").paginate(ChangeSetName=change)
    changes = [c["ResourceChange"] for page in pages for c in page["Changes"]]
    for resource in changes:
        print(resource["Action"], resource["ResourceType"], resource["LogicalResourceId"], resource.get("Replacement",""), flush=True)
        if resource["Action"] == "Remove" or resource.get("Replacement") == "True" or (
                resource.get("Replacement") == "Conditional" and resource["ResourceType"] in
                {"AWS::DynamoDB::Table","AWS::Cognito::UserPool","AWS::CloudFront::Distribution"}):
            raise RuntimeError(f"Review destructive change set before execution: {change}")
    cf.execute_change_set(ChangeSetName=change)
    waiter = "stack_create_complete" if creating else "stack_update_complete"
    cf.get_waiter(waiter).wait(StackName=stack, WaiterConfig={"Delay":10,"MaxAttempts":240})

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["development", "testing", "production"])
    parser.add_argument("--run-id", required=True, type=int)
    parser.add_argument("--zone", required=True)
    parser.add_argument("--certificate", required=True)
    parser.add_argument("--region", default="us-east-1")
    args = parser.parse_args()
    repo = "LynxPardelle/pedidos-b2b"
    cfg = json.loads(Path("infra/environments.json").read_text(encoding="utf-8"))[args.stage]
    branch = cfg["branch"]
    result = gh_json(f"repos/{repo}/actions/runs/{args.run_id}")
    head = gh_json(f"repos/{repo}/git/ref/heads/{branch}")["object"]["sha"]
    if (result["event"], result["head_branch"], result["head_sha"],
            result["path"], result["head_repository"]["full_name"]) != (
            "push", branch, head, ".github/workflows/ci.yml", repo):
        raise ValueError("Expected successful lane push CI at the current remote commit")
    jobs = gh_json(f"repos/{repo}/actions/runs/{args.run_id}/jobs")["jobs"]
    if not any(j["name"] == "zoo/ci" and j["conclusion"] == "success" for j in jobs):
        raise ValueError("CI verification has not passed on the requested revision")
    session = boto3.Session(region_name=args.region)
    account = session.client("sts").get_caller_identity()["Account"]
    parts = args.certificate.split(":")
    if parts[:5] != ["arn", "aws", "acm", "us-east-1", account]:
        raise ValueError("Expected a CloudFront certificate from this account in us-east-1")
    zone = session.client("route53").get_hosted_zone(Id=args.zone)["HostedZone"]
    if zone["Name"] != "lynxpardelle.com." or zone["Config"]["PrivateZone"]:
        raise ValueError("Wrong public zone")
    cert = session.client("acm", region_name="us-east-1").describe_certificate(CertificateArn=args.certificate)["Certificate"]
    if cert["Status"] != "ISSUED" or not {cfg["webHost"], "*.lynxpardelle.com"}.intersection(cert["SubjectAlternativeNames"]):
        raise ValueError("Certificate does not cover web origin")
    cf = session.client("cloudformation")
    bucket = outputs(cf, "surtironda-release-artifacts")["ArtifactsBucketName"]
    with tempfile.TemporaryDirectory(prefix="surtironda-release-") as directory:
        base = Path(directory)
        archive = base / "source.zip"
        run("git", "archive", "-o", str(archive), head, "infra", "services")
        with zipfile.ZipFile(archive) as code:
            code.extractall(base)
        artifact = base / "web/dist/lambda"
        run("gh", "run", "download", str(args.run_id), "-R", repo, "-n", "web-" + head, "-D", str(artifact))
        if not (artifact / "index.mjs").is_file() or not (artifact / "server/server.mjs").is_file():
            raise ValueError("Incomplete SSR artifact")
        def deploy(template, stack, params):
            packaged = base / ("packaged-" + template)
            run("aws", "cloudformation", "package", "--region", args.region, "--template-file", str(base/"infra"/template),
                "--s3-bucket", bucket, "--s3-prefix", f"{args.stage}/{head}", "--output-template-file", str(packaged))
            print(f"Deploying {stack} from {head}", flush=True)
            apply_template(cf,stack,packaged,params,args.stage,head)
        deploy("template.yaml",cfg["stackName"],{"Stage":args.stage})
        out = outputs(cf, cfg["stackName"])
        deploy("web.yaml",cfg["webStack"],{
            "Stage":args.stage,"CertificateArn":args.certificate,"HostedZoneId":args.zone,
            **{k:out[k] for k in ("ApiDomain","CognitoDomain","CognitoClientId")}})
        print(f"Deployed {cfg['webHost']} at {head}",flush=True)

if __name__ == "__main__":
    main()
