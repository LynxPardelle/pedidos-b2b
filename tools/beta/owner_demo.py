"""Provision the owner's two persistent demo identities. Writes require --apply."""
import argparse
import hashlib
import json
import logging
import re
import secrets
import sys

import boto3
from botocore.exceptions import ClientError


HOSTS = {"production": "https://surtironda.lynxpardelle.com", "testing": "https://surtironda-testing.lynxpardelle.com"}
OWNER = "surtironda-owner-demo-v1"
ACCOUNT = "demostracion"
PRODUCTS = {"version": "demo-1", "currency": "MXN", "items": [
    {"sku": "DEMO-A", "name": "Caja de muestra", "available": True, "unitPriceMinor": 1250},
    {"sku": "DEMO-B", "name": "Kit de muestra", "available": True, "unitPriceMinor": 7300}]}


class Refused(Exception):
    """Reasons are static and safe to display."""


def code(error):
    return error.response.get("Error", {}).get("Code", "")


def validate_secret(raw, stack_id, pool, role, stage):
    if (raw.get("owner") != OWNER or raw.get("stack") != stack_id or raw.get("pool") != pool
            or raw.get("role") != role or raw.get("url") != HOSTS[stage] + "/pedidos"
            or not re.fullmatch(r"[0-9a-f]{32}", raw.get("nonce", ""))
            or raw.get("email") != "demo." + role + "." + raw["nonce"] + "@example.invalid"
            or not isinstance(raw.get("password"), str) or len(raw["password"]) < 40):
        raise Refused("El parámetro existente no pertenece a esta demo y stack.")
    return raw


def secret_for(ssm, stack_id, pool, role, apply, stage="production"):
    name = f"/surtironda/{stage}/beta-demo/{role}"

    def read():
        param = ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]
        if param["Type"] != "SecureString":
            raise Refused("El parámetro existente no tiene el tipo SecureString.")
        return validate_secret(json.loads(param["Value"]), stack_id, pool, role, stage)

    try:
        return read()
    except ClientError as error:
        if code(error) != "ParameterNotFound":
            raise
    if not apply:
        return None
    nonce = secrets.token_hex(16)
    value = {"owner": OWNER, "stack": stack_id, "pool": pool, "role": role, "url": HOSTS[stage] + "/pedidos",
             "nonce": nonce, "email": "demo." + role + "." + nonce + "@example.invalid",
             "password": "Sr1!" + secrets.token_urlsafe(32)}
    try:
        ssm.put_parameter(Name=name, Value=json.dumps(value, separators=(",", ":")),
                          Type="SecureString", Tier="Standard", Overwrite=False,
                          Description=f"SurtiRonda {stage} owner demo {role}")
    except ClientError as error:
        if code(error) != "ParameterAlreadyExists":
            raise
        return read()
    return value


def create_identity(cognito, pool, actor, apply):
    ref = {"UserPoolId": pool, "Username": actor["email"]}
    marker = OWNER + "-" + actor["nonce"]

    def inspect():
        user = cognito.admin_get_user(**ref)
        attrs = {a["Name"]: a["Value"] for a in user.get("UserAttributes", [])}
        if (not user["Enabled"] or attrs.get("email") != ref["Username"] or attrs.get("name") != marker
                or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", attrs.get("sub", ""))):
            raise Refused("La identidad existente no coincide con el propietario registrado de la demo.")
        if user["UserStatus"] not in ("CONFIRMED", "FORCE_CHANGE_PASSWORD"):
            raise Refused("La identidad requiere revisión manual.")
        return user["UserStatus"], attrs["sub"]

    try:
        status, sub = inspect()
    except ClientError as error:
        if code(error) != "UserNotFoundException":
            raise
        if not apply:
            return None
        try:
            cognito.admin_create_user(**ref, MessageAction="SUPPRESS", UserAttributes=[
                {"Name": "email", "Value": actor["email"]}, {"Name": "name", "Value": marker}])
        except ClientError as race:
            if code(race) != "UsernameExistsException":
                raise
        status, sub = inspect()
    if apply and status == "FORCE_CHANGE_PASSWORD":
        cognito.admin_set_user_password(**ref, Password=actor["password"], Permanent=True)
    return sub


def strings(fields):
    return {key: {"S": value} for key, value in fields.items()}


def ensure_owned_row(db, table, fields, apply, identity=False):
    item = strings(fields)
    key = {name: item[name] for name in ("PK", "SK")}

    def existing():
        if identity:
            result = db.query(TableName=table, ConsistentRead=True, Limit=2, KeyConditionExpression="PK = :subject",
                              ExpressionAttributeValues={":subject": key["PK"]})
            rows = result.get("Items", [])
            if len(rows) > 1 or result.get("LastEvaluatedKey"):
                raise Refused("La identidad de demostración tiene filas inesperadas.")
            return rows[0] if rows else None
        return db.get_item(TableName=table, ConsistentRead=True, Key=key).get("Item")

    def verify(row):
        if row != item:
            raise Refused("Se encontró una membresía o un catálogo distinto. No se sobrescribió.")

    row = existing()
    if row is not None:
        verify(row)
    elif apply:
        try:
            db.put_item(TableName=table, Item=item, ConditionExpression="attribute_not_exists(PK)")
        except ClientError as error:
            if code(error) != "ConditionalCheckFailedException":
                raise
            verify(existing())


def run(region, account, apply, profile=None, stage="production"):
    if stage not in HOSTS:
        raise Refused("Sólo se admite testing o production.")
    stack_name = "surtironda-" + stage
    if not re.fullmatch(r"[a-z]{2}(-[a-z0-9]+)+-\d+", region) or not re.fullmatch(r"\d{12}", account):
        raise Refused("Indica región e ID de cuenta AWS válidos.")
    session = boto3.Session(profile_name=profile, region_name=region)
    stack = session.client("cloudformation").describe_stacks(StackName=stack_name)["Stacks"][0]
    arn = stack["StackId"].split(":")
    outputs = {o["OutputKey"]: o["OutputValue"] for o in stack["Outputs"]}
    if (arn[3:5] != [region, account] or stack["StackName"] != stack_name or outputs["Stage"] != stage
            or stack["StackStatus"] not in ("CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE")
            or not outputs["UserPoolId"].startswith(region + "_")):
        raise Refused("La región, cuenta o stack no coincide con el ambiente solicitado.")
    pool = outputs["UserPoolId"]
    org = "demo-" + hashlib.sha256(stack["StackId"].encode()).hexdigest()[:20]
    commerce = f"ORG#{org}#ACCOUNT#{ACCOUNT}"
    db, cognito, ssm = [session.client(name) for name in ("dynamodb", "cognito-idp", "ssm")]
    ensure_owned_row(db, outputs["CatalogTableName"], {
        "PK": commerce, "SK": "CATALOG", "demoOwner": OWNER,
        "data": json.dumps(PRODUCTS, separators=(",", ":"))}, apply)
    for role in ("buyer", "seller"):
        actor = secret_for(ssm, stack["StackId"], pool, role, apply, stage)
        if actor is None:
            continue
        sub = create_identity(cognito, pool, actor, apply)
        if sub is None:
            continue
        fields = {"PK": "SUB#" + sub, "SK": commerce, "status": "active", "role": role,
                  "organizationId": org, "accountId": ACCOUNT, "demoOwner": OWNER}
        if role == "buyer":
            fields["buyerId"] = sub
        ensure_owned_row(db, outputs["MembershipsTableName"], fields, apply, identity=True)
    print("Demo de propietario preparada." if apply else "Previsualización de la demo completada. --apply prepara los elementos ausentes.")
    print("Parámetros SecureString:", *(f"/surtironda/{stage}/beta-demo/{role}" for role in ("buyer", "seller")))


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--region", required=True)
    parser.add_argument("--aws-account", required=True)
    parser.add_argument("--profile")
    parser.add_argument("--stage", choices=HOSTS, default="production")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    try:
        run(args.region, args.aws_account, args.apply, args.profile, args.stage)
    except Exception as err:
        # Avoid emitting SDK payloads, arguments or credentials.
        reason = str(err) if isinstance(err, Refused) else code(err) if isinstance(err, ClientError) else type(err).__name__
        print("No se pudo preparar la demo:", reason, file=sys.stderr)
        sys.exit(1)
