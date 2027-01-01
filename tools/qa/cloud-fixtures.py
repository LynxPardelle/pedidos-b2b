"""Private subprocess used by cloud-beta.mjs. All inputs arrive through stdin."""
import json
import logging
import re
import sys

import boto3
from botocore.exceptions import ClientError

logging.disable(logging.CRITICAL)
STAGES = {
    "development": "surtironda-dev.lynxpardelle.com",
    "testing": "surtironda-testing.lynxpardelle.com",
    "production": "surtironda.lynxpardelle.com",
}


def email(run, actor):
    return f"qa.{run}.{actor}@example.invalid"


def member(run, actor):
    org = f"qa-{run}" + ("-external" if actor == "external" else "")
    account = "externa" if actor == "external" else "centro"
    return org, account, f"ORG#{org}#ACCOUNT#{account}"


def put_strings(db, table, fields):
    db.put_item(TableName=table, Item={key: {"S": val} for key, val in fields.items()},
                ConditionExpression="attribute_not_exists(PK)")


def snapshot(price):
    return json.dumps({"version": "qa-" + str(price), "currency": "MXN", "items": [
        {"sku": "CAJA-1", "name": "Caja de prueba", "available": True, "unitPriceMinor": price}
    ]}, separators=(",", ":"))


def checked_user(cognito, pool, run, actor):
    result = cognito.admin_get_user(UserPoolId=pool, Username=email(run, actor))
    attrs = {a["Name"]: a["Value"] for a in result["UserAttributes"]}
    if attrs.get("email") != email(run, actor) or attrs.get("name") != "SurtiRonda QA " + run or not attrs.get("sub"):
        raise ValueError("Unexpected synthetic identity")
    return attrs["sub"]


def execute(request):
    stage, run, action = (request[k] for k in ("stage", "run", "action"))
    if stage not in STAGES or not re.fullmatch(r"[0-9a-f]{12}", run):
        raise ValueError("Invalid environment or fixture identifier")
    if action not in ("inspect", "prepare", "reprice", "revoke", "cleanup"):
        raise ValueError("Unknown fixture action")
    if stage == "production" and action in ("reprice", "revoke"):
        raise ValueError("Production smoke only")
    region = request["region"]
    if not re.fullmatch(r"[a-z]{2}(-[a-z]+)+-\d", region):
        raise ValueError("Invalid AWS region")
    session = boto3.Session(region_name=region)
    cfn, db, cognito = (session.client(name) for name in ("cloudformation", "dynamodb", "cognito-idp"))
    stack = cfn.describe_stacks(StackName="surtironda-" + stage)["Stacks"][0]
    outputs = {o["OutputKey"]: o["OutputValue"] for o in stack["Outputs"]}
    if outputs["Stage"] != stage or not outputs["UserPoolId"].startswith(region + "_"):
        raise ValueError("Stack and stage do not match")
    pool, memberships, catalog = (outputs[k] for k in ("UserPoolId", "MembershipsTableName", "CatalogTableName"))
    if action == "inspect":
        return {"host": STAGES[stage], "issuer": outputs["CognitoDomain"], "clientId": outputs["CognitoClientId"]}
    if action == "prepare":
        for actor in ("buyer", "seller", "external"):
            username = email(run, actor)
            cognito.admin_create_user(UserPoolId=pool, Username=username, MessageAction="SUPPRESS",
                                      UserAttributes=[{"Name": "name", "Value": "SurtiRonda QA " + run},
                                                      {"Name": "email", "Value": username},
                                                      {"Name": "email_verified", "Value": "true"}])
            cognito.admin_set_user_password(UserPoolId=pool, Username=username,
                                            Password=request["passwords"][actor], Permanent=True)
            subject = checked_user(cognito, pool, run, actor)
            org, account, sk = member(run, actor)
            fields = {"PK": "SUB#" + subject, "SK": sk, "role": "seller" if actor == "seller" else "buyer",
                      "status": "active", "organizationId": org, "accountId": account, "qaRun": run}
            if actor != "seller":
                fields["buyerId"] = f"qa-{run}-{actor}"
            put_strings(db, memberships, fields)
        for actor, price in (("buyer", 1200), ("external", 4800)):
            put_strings(db, catalog, {"PK": member(run, actor)[2], "SK": "CATALOG",
                                      "data": snapshot(price), "qaRun": run})
    elif action == "reprice":
        db.update_item(TableName=catalog, Key={"PK": {"S": member(run, "buyer")[2]}, "SK": {"S": "CATALOG"}},
                       ConditionExpression="qaRun = :run AND #data = :old", UpdateExpression="SET #data = :new",
                       ExpressionAttributeNames={"#data": "data"},
                       ExpressionAttributeValues={":run": {"S": run}, ":old": {"S": snapshot(1200)},
                                                  ":new": {"S": snapshot(1550)}})
    elif action == "revoke":
        sub = checked_user(cognito, pool, run, "buyer")
        db.update_item(TableName=memberships, Key={"PK": {"S": "SUB#" + sub}, "SK": {"S": member(run, "buyer")[2]}},
                       ConditionExpression="qaRun = :run", UpdateExpression="SET #status = :revoked",
                       ExpressionAttributeNames={"#status": "status"},
                       ExpressionAttributeValues={":run": {"S": run}, ":revoked": {"S": "revoked"}})
    else:
        # A partial run is safe to clean again. Delete only rows tagged with this run.
        def remove(table, pk, sk):
            db.delete_item(TableName=table, Key={"PK": {"S": pk}, "SK": {"S": sk}},
                           ConditionExpression="attribute_not_exists(PK) OR qaRun = :run",
                           ExpressionAttributeValues={":run": {"S": run}})
        for actor in ("buyer", "external"):
            remove(catalog, member(run, actor)[2], "CATALOG")
        for actor in ("buyer", "seller", "external"):
            try:
                sub = checked_user(cognito, pool, run, actor)
            except cognito.exceptions.UserNotFoundException:
                continue
            remove(memberships, "SUB#" + sub, member(run, actor)[2])
            cognito.admin_delete_user(UserPoolId=pool, Username=email(run, actor))
    return {"ok": True}


if __name__ == "__main__":
    try:
        print(json.dumps(execute(json.load(sys.stdin))))
    except Exception as error:
        # SDK errors can contain request data. Return only their standardized code.
        code = error.response["Error"]["Code"] if isinstance(error, ClientError) else type(error).__name__
        print(json.dumps({"error": code}))
        sys.exit(1)
