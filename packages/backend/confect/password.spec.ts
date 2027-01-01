import { FunctionSpec, GroupSpec } from '@confect/core';
import RequireUser from './middleware/RequireUser.spec';
import { NewPassword, SetPasswordResult } from './schemas/setPassword';

export default GroupSpec.make().addFunction(
	FunctionSpec.internalMutation({
		name: 'setFirst',
		args: () => NewPassword.fields,
		returns: () => SetPasswordResult
	}).middleware(RequireUser)
);
