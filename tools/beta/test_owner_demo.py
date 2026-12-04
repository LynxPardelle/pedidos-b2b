import json
import unittest
from unittest.mock import Mock

from botocore.exceptions import ClientError

from owner_demo import create_identity, ensure_owned_row, secret_for, Refused, strings

STACK = "arn:aws:cloudformation:us-east-1:111111111111:stack/surtironda-production/demo"
POOL = "us-east-1_synthetic"


def missing(code):
    return ClientError({"Error": {"Code": code}}, "synthetic")


class OwnerDemo(unittest.TestCase):
    def test_password_only_in_nonoverwriting_secure_parameter_and_stable_on_retry(self):
        client = Mock()
        client.get_parameter.side_effect = missing("ParameterNotFound")
        self.assertIsNone(secret_for(client, STACK, POOL, "buyer", False))
        client.put_parameter.assert_not_called()
        actor = secret_for(client, STACK, POOL, "buyer", True)
        request = client.put_parameter.call_args.kwargs
        self.assertEqual(request["Type"], "SecureString")
        self.assertEqual(request["Tier"], "Standard")
        self.assertFalse(request["Overwrite"])
        self.assertGreater(len(actor["password"]), 40)
        client.get_parameter.side_effect = None
        client.get_parameter.return_value = {"Parameter": {"Type": "SecureString", "Value": request["Value"]}}
        self.assertTrue(secret_for(client, STACK, POOL, "buyer", True) == actor)
        self.assertEqual(client.put_parameter.call_count, 1)
        with self.assertRaises(Refused):
            secret_for(client, STACK, "foreign-pool", "buyer", True)

    def test_pending_account_receives_permanent_secret_and_no_email_but_confirmed_account_is_untouched(self):
        actor = {"email": "demo@example.invalid", "nonce": "example", "password": "synthetic"}
        user = {"Enabled": True, "UserStatus": "FORCE_CHANGE_PASSWORD", "UserAttributes": [
            {"Name": "email", "Value": actor["email"]}, {"Name": "sub", "Value":"sub-demo"},
            {"Name": "name", "Value": "surtironda-owner-demo-v1-example"}]}
        pool = Mock()
        pool.admin_get_user.side_effect = [missing("UserNotFoundException"), user]
        self.assertEqual(create_identity(pool, POOL, actor, True), "sub-demo")
        self.assertEqual(pool.admin_create_user.call_args.kwargs["MessageAction"], "SUPPRESS")
        self.assertTrue(pool.admin_set_user_password.call_args.kwargs["Permanent"])
        user["UserStatus"] = "CONFIRMED"
        pool.admin_get_user.side_effect = None
        pool.admin_get_user.return_value = user
        create_identity(pool, POOL, actor, True)
        self.assertEqual(pool.admin_set_user_password.call_count, 1)
        user["UserAttributes"][-1]["Value"] = "foreign"
        with self.assertRaises(Refused):
            create_identity(pool, POOL, actor, True)
        self.assertEqual(pool.admin_set_user_password.call_count, 1)

    def test_testing_uses_separate_secure_paths_and_rejects_cross_stage_records(self):
        client = Mock()
        client.get_parameter.side_effect = missing("ParameterNotFound")
        test_stack = STACK.replace("production", "testing")
        actor = secret_for(client, test_stack, POOL, "seller", True, stage="testing")
        self.assertEqual(actor["url"], "https://surtironda-testing.lynxpardelle.com/pedidos")
        self.assertEqual(client.put_parameter.call_args.kwargs["Name"], "/surtironda/testing/beta-demo/seller")
        client.get_parameter.side_effect = None
        client.get_parameter.return_value = {"Parameter": {"Type": "SecureString", "Value": json.dumps(actor)}}
        with self.assertRaises(Refused):
            secret_for(client, STACK, POOL, "seller", False)
        self.assertEqual(client.get_parameter.call_args.kwargs["Name"], "/surtironda/production/beta-demo/seller")

    def test_refuses_foreign_catalog_and_additional_memberships(self):
        db = Mock()
        values = {"PK": "scope", "SK": "item", "demoOwner": "ours"}
        db.get_item.return_value = {}
        ensure_owned_row(db, "table", values, True)
        self.assertEqual(db.put_item.call_args.kwargs["ConditionExpression"], "attribute_not_exists(PK)")
        db.get_item.return_value = {"Item": strings(dict(values, demoOwner="other"))}
        with self.assertRaises(Refused):
            ensure_owned_row(db, "table", values, True)
        db.query.return_value = {"Items": [strings(values), strings(dict(values, SK="another"))]}
        with self.assertRaises(Refused):
            ensure_owned_row(db, "table", values, True, identity=True)
        self.assertEqual(db.put_item.call_count, 1)


if __name__ == "__main__":
    unittest.main()
