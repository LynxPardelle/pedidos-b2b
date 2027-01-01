"""Offline tests for cloud QA provisioning. No AWS client is constructed."""
import importlib.util
import pathlib
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("cloud_fixtures", pathlib.Path(__file__).with_name("cloud-fixtures.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)


class FixturesTest(unittest.TestCase):
    def setUp(self):
        self.request = dict(stage="development", region="us-east-1", run="0123456789ab")
        self.db, self.pool, self.cfn = Mock(), Mock(), Mock()
        self.pool.exceptions.UserNotFoundException = type("UserNotFoundException", (Exception,), {})
        self.cfn.describe_stacks.return_value = {"Stacks": [{"Outputs": [
            {"OutputKey": k, "OutputValue": v} for k, v in dict(
                Stage="development", UserPoolId="us-east-1_demo", MembershipsTableName="members",
                CatalogTableName="catalog", CognitoDomain="https://qa.invalid", CognitoClientId="demo",
            ).items()
        ]}]}
        clients = {"cloudformation": self.cfn, "dynamodb": self.db, "cognito-idp": self.pool}
        self.session = patch.object(fixtures.boto3, "Session").start()
        self.addCleanup(patch.stopall)
        self.session.return_value.client.side_effect = clients.__getitem__
        def user(**kwargs):
            address = kwargs["Username"]
            return {"UserAttributes": [
                {"Name": "sub", "Value": address.split(".")[2].split("@")[0]},
                {"Name": "email", "Value": address}, {"Name": "name", "Value": "SurtiRonda QA " + self.request["run"]},
            ]}
        self.pool.admin_get_user.side_effect = user

    def test_seed_uses_distinct_namespaces_and_never_sends_invitations(self):
        fixtures.execute({**self.request, "action": "prepare", "passwords": dict.fromkeys(["buyer", "seller", "external"], "dummy")})
        self.assertEqual(self.pool.admin_create_user.call_count, 3)
        self.assertTrue(all(call.kwargs["MessageAction"] == "SUPPRESS" for call in self.pool.admin_create_user.call_args_list))
        writes = [call.kwargs for call in self.db.put_item.call_args_list]
        self.assertTrue(all(write["ConditionExpression"] == "attribute_not_exists(PK)" for write in writes))
        catalogs = [write["Item"] for write in writes if write["TableName"] == "catalog"]
        self.assertEqual(len({item["PK"]["S"] for item in catalogs}), 2)
        self.assertTrue(all(write["Item"]["qaRun"]["S"] == self.request["run"] for write in writes))

    def test_cleanup_deletes_only_own_namespace_and_matching_tag(self):
        fixtures.execute({**self.request, "action": "cleanup"})
        self.assertEqual(self.pool.admin_delete_user.call_count, 3)
        self.assertEqual(self.db.delete_item.call_count, 5)
        for call in self.db.delete_item.call_args_list:
            self.assertIn("qaRun = :run", call.kwargs["ConditionExpression"])
            self.assertEqual(call.kwargs["ExpressionAttributeValues"][":run"]["S"], self.request["run"])

    def test_rejects_repricing_production_before_constructing_clients(self):
        with self.assertRaises(ValueError):
            fixtures.execute({**self.request, "stage": "production", "action": "reprice"})
        self.session.assert_not_called()

    def test_rejects_an_unrelated_account_before_deleting_it(self):
        self.pool.admin_get_user.side_effect = None
        self.pool.admin_get_user.return_value = {"UserAttributes": [{"Name": "name", "Value": "Unrelated"}]}
        with self.assertRaises(ValueError):
            fixtures.execute({**self.request, "action": "cleanup"})
        self.pool.admin_delete_user.assert_not_called()

    def test_rejects_mismatched_stack_before_writing_catalog(self):
        with self.assertRaises(ValueError):
            fixtures.execute({**self.request, "stage": "testing", "action": "reprice"})
        self.db.update_item.assert_not_called()


if __name__ == "__main__":
    unittest.main()
