// The walking game for the New Bern Grand Marina: a first-person visitor who can stroll, jog or fly, the on-screen
// text, the freight train on the trestle, and an automatic photographer used to check the scene.
#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "GameFramework/Character.h"
#include "GameFramework/GameModeBase.h"
#include "GameFramework/HUD.h"
#include "Marina.generated.h"

class UCameraComponent;
class UStaticMesh;
class UStaticMeshComponent;
class UInstancedStaticMeshComponent;

/** Walk with WASD, look with the mouse, Shift jogs, F flies. Also works with a game controller. */
UCLASS()
class NEWBERNMARINA_API AMarinaCharacter : public ACharacter
{
	GENERATED_BODY()
public:
	AMarinaCharacter();
	virtual void Tick(float DeltaSeconds) override;

	/** Jump to a slip: open the console with the ` key and type  Slip B23  */
	UFUNCTION(Exec) void Slip(const FString& Key);

	UPROPERTY(EditAnywhere, Category = "Marina") float WalkSpeed = 215.f;   // 7 ft/s, as on the website
	UPROPERTY(EditAnywhere, Category = "Marina") float JogSpeed = 490.f;    // 16 ft/s
	UPROPERTY(EditAnywhere, Category = "Marina") float FlySpeed = 1800.f;
	UPROPERTY(VisibleAnywhere, Category = "Marina") TObjectPtr<UCameraComponent> Camera;
	bool bFlying = false;

private:
	void SetFlying(bool bOn);
	void SelfTest(float DeltaSeconds);
	bool bSelfTest = false;
	float TestTime = 0.f, LastLog = -1.f;
	FVector TestStart = FVector::ZeroVector;
};

/** Slip names and where to stand for each one, filled in by the setup script. */
UCLASS()
class NEWBERNMARINA_API AMarinaInfo : public AActor
{
	GENERATED_BODY()
public:
	AMarinaInfo();
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") TArray<FString> SlipKeys;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") TArray<FVector> SlipSpots;
	int32 Nearest(const FVector& P, float MaxDist) const;
};

/** Many copies of one mesh (boards, pilings, boats, trees...) drawn as one thing. Swap the mesh to upgrade them all. */
UCLASS()
class NEWBERNMARINA_API AMarinaCopies : public AActor
{
	GENERATED_BODY()
public:
	AMarinaCopies();
	UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Marina") TObjectPtr<UInstancedStaticMeshComponent> Copies;
	/** Colors is empty or one per copy; materials read it as per-instance custom data 0-2. */
	UFUNCTION(BlueprintCallable, Category = "Marina") void Fill(UStaticMesh* Mesh, const TArray<FTransform>& Transforms, const TArray<FLinearColor>& Colors);
};

/** A freight train that crosses the river on the trestle, southbound as on the website, again and again.
 *  Meant to run in the editor without Play too, but that has not been seen working. */
UCLASS()
class NEWBERNMARINA_API AMarinaTrain : public AActor
{
	GENERATED_BODY()
public:
	AMarinaTrain();
	virtual void Tick(float DeltaSeconds) override;
	virtual bool ShouldTickIfViewportsOnly() const override { return true; }

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") TObjectPtr<UStaticMesh> Loco;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") TArray<TObjectPtr<UStaticMesh>> Cars;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") TArray<FVector> Track;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") int32 NumCars = 24;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") float Speed = 1340.f;      // 30 mph
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") float RestSeconds = 10.f;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") float StartAt = 62000.f;    // where the engine is when you arrive: about to roll onto the bridge
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") float LocoGap = 1650.f;    // engine middle to first car
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "Marina") float CarGap = 1340.f;     // car middle to car middle

private:
	void MakeUp();
	bool PointAt(float Distance, FVector& Out) const;
	UPROPERTY(Transient, DuplicateTransient) TArray<TObjectPtr<UStaticMeshComponent>> Units;
	float Head = 0.f, Length = 0.f, Rest = 0.f;
	int32 LastLog = -1;
};

UCLASS()
class NEWBERNMARINA_API AMarinaHUD : public AHUD
{
	GENERATED_BODY()
public:
	virtual void DrawHUD() override;
private:
	TWeakObjectPtr<AMarinaInfo> Info;
	float Shown = 0.f;
};

/** With -MarinaShots=<folder> on the command line, photographs every camera tagged "Shot", then quits.
 *  With -MarinaFilm=<route file> -MarinaFilmOut=<folder>, flies that route and saves every second tick as a frame. */
UCLASS()
class NEWBERNMARINA_API AMarinaGameMode : public AGameModeBase
{
	GENERATED_BODY()
public:
	AMarinaGameMode();
	virtual void BeginPlay() override;
	virtual void Tick(float DeltaSeconds) override;
private:
	TArray<TWeakObjectPtr<AActor>> Shots;
	FString ShotDir;
	int32 ShotIndex = -1;
	float ShotTime = 0.f;
	double FpsFrom = 0.0;   // real clock and frame count over the last two seconds before each picture
	uint64 FpsFrame = 0;
	bool bTaken = false;

	struct FFilmPoint { FString Shot; FVector At; FRotator Look; float Fov; };
	bool LoadFilm(const FString& File);
	void FilmTick(APlayerController* PC);
	TArray<FFilmPoint> Film;
	FString FilmDir;
	UPROPERTY() TObjectPtr<class ACameraActor> FilmCamera;
	int32 FilmAt = 0, FilmWait = 0, FilmFrame = 0, FilmEvery = 2;
};
