using UnrealBuildTool;

public class NewBernMarinaTarget : TargetRules
{
	public NewBernMarinaTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Game;
		DefaultBuildSettings = BuildSettingsVersion.Latest;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		ExtraModuleNames.Add("NewBernMarina");
	}
}
