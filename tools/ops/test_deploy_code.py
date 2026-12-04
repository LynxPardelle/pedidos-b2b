import unittest
from copy import deepcopy

from deploy_code import check_changes


class ChangeSetTests(unittest.TestCase):
    def test_only_updates_to_lambda_code_can_execute(self):
        modification = {"Action": "Modify", "ResourceType": "AWS::Lambda::Function", "Replacement": "False",
                        "Scope": ["Properties"], "LogicalResourceId": "OrdersFunction",
                        "Details": [{"Target": {"Attribute": "Properties", "Name": "Code"}}]}
        valid = {"StackId": "stack", "ExecutionStatus": "AVAILABLE", "Status": "CREATE_COMPLETE",
                 "Changes": [{"ResourceChange": modification}]}
        check_changes(valid, "stack", {"OrdersFunction"})
        for field, value in [("Action", "Add"), ("Action", "Remove"), ("Replacement", "Conditional"),
                             ("ResourceType", "AWS::IAM::Role"), ("LogicalResourceId", "Other"),
                             ("Scope", ["Tags"]), ("Details", []),
                             ("Details", [{"Target": {"Name": "Role", "Attribute": "Properties"}}])]:
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                changed = deepcopy(valid)
                changed["Changes"][0]["ResourceChange"][field] = value
                check_changes(changed, "stack", {"OrdersFunction"})
