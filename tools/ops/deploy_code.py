"""Deploy code-only change sets to already bootstrapped stacks from GitHub Actions."""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


def aws(*args):
    result = subprocess.run(["aws", *args, "--no-cli-pager"], text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, check=False)
    if result.returncode:
        raise RuntimeError(result.stdout)
    return result.stdout


def cf(command, *args):
    return aws("cloudformation", command, *args)


def check_changes(plan, stack_id, logical_ids):
    if (plan["StackId"], plan["ExecutionStatus"], plan["Status"]) != (stack_id, "AVAILABLE", "CREATE_COMPLETE"):
        raise ValueError("Change set does not match the verified stack")
    for entry in plan["Changes"]:
        change = entry.get("ResourceChange", {})
        details = change.get("Details", [])
        if not (change.get("LogicalResourceId") in logical_ids and change.get("Action") == "Modify"
                and change.get("ResourceType") == "AWS::Lambda::Function"
                and change.get("Replacement") == "False" and change.get("Scope") == ["Properties"]
                and details and all(d.get("Target", {}).get("Attribute") == "Properties"
                                    and d["Target"].get("Name") == "Code" for d in details)):
            raise ValueError("La topología o configuración requiere entrega por operador: " +
                             str(change.get("LogicalResourceId")))


def main():
    stage = os.environ["DEPLOY_STAGE"]
    config = json.loads(Path("infra/environments.json").read_text())[stage]
    revision = os.environ["GITHUB_SHA"]
    if config["branch"] != os.environ["GITHUB_REF_NAME"] or not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError("Unexpected GitHub lane or revision")
    bucket = os.environ["AWS_ARTIFACT_BUCKET"]
    prefix = f"{stage}/{revision}"
    backend = config["stackName"]
    web = config["webStack"]
    stack_info = {}
    for name in [backend, web]:
        info = json.loads(cf("describe-stacks", "--stack-name", name, "--output", "json"))["Stacks"][0]
        tags = {t["Key"]: t["Value"] for t in info["Tags"]}
        if info.get("RoleARN") or info["StackStatus"] not in {
            "CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"
        } or tags != {"Product": "SurtiRonda", "Stage": stage}:
            raise ValueError(f"El operador debe reconciliar {name} antes de entregar código.")
        stack_info[name] = info
    outputs = {o["OutputKey"]: o["OutputValue"] for o in stack_info[backend]["Outputs"]}
    web_params = {"CertificateArn": os.environ["WEB_CERTIFICATE_ARN"], "HostedZoneId": os.environ["WEB_ZONE_ID"],
                  **{key: outputs[key] for key in ("ApiDomain", "CognitoDomain", "CognitoClientId")}}
    pending = {}
    try:
        with tempfile.TemporaryDirectory() as folder:
            for name, template, ids, params in [
                (backend, "template.yaml", {"HealthFunction","SessionFunction","CatalogFunction","OrdersFunction","FulfillmentFunction"}, {}),
                (web, "web.yaml", {"WebFunction"}, web_params),
            ]:
                packaged = str(Path(folder) / template)
                cf("package", "--template-file", "infra/" + template, "--s3-bucket", bucket,
                   "--s3-prefix", prefix, "--output-template-file", packaged)
                message = cf("deploy", "--template-file", packaged, "--stack-name", name,
                             "--no-execute-changeset", "--no-fail-on-empty-changeset", "--capabilities", "CAPABILITY_IAM",
                             "--tags", "Product=SurtiRonda", "Stage=" + stage, "--parameter-overrides",
                             "Stage=" + stage, *[k + "=" + v for k, v in params.items()])
                if f"No changes to deploy. Stack {name} is up to date" in message:
                    continue
                match = re.search(r"--change-set-name (arn:[^\s]+)", message)
                if not match:
                    raise RuntimeError(f"Cannot identify the change set for {name}: {message}")
                pending[name] = match.group(1)
                plan = json.loads(cf("describe-change-set", "--stack-name", name, "--change-set-name", pending[name],
                                     "--output", "json"))
                check_changes(plan, stack_info[name]["StackId"], ids)
        for name, change_id in list(pending.items()):
            cf("execute-change-set", "--stack-name", name, "--change-set-name", change_id)
            del pending[name]
            cf("wait", "stack-update-complete", "--stack-name", name)
            print(f"Updated {name} at {revision}")
    finally:
        for name, change_id in pending.items():
            cf("delete-change-set", "--stack-name", name, "--change-set-name", change_id)


if __name__ == "__main__":
    main()
