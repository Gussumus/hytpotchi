package ru.hytpotchi.cosmetics.mixin;

import net.minecraft.client.renderer.entity.player.AvatarRenderer;
import net.minecraft.client.renderer.entity.state.AvatarRenderState;
import net.minecraft.core.ClientAsset;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.Avatar;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.entity.player.PlayerSkin;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import ru.hytpotchi.cosmetics.Cosmetics;

/**
 * Анимированный плащ Plus: после того как игра собрала состояние игрока для рендера, меняем
 * текстуру плаща на нынешний кадр. Дальше плащ рисует сама игра — с колыханием и на элитрах.
 */
@Mixin(AvatarRenderer.class)
abstract class AvatarRendererMixin {
	@Inject(
		method = "extractRenderState(Lnet/minecraft/world/entity/Avatar;Lnet/minecraft/client/renderer/entity/state/AvatarRenderState;F)V",
		at = @At("TAIL")
	)
	private void hytpotchi$animatedCape(Avatar entity, AvatarRenderState state, float partialTicks, CallbackInfo ci) {
		if (!(entity instanceof Player player)) {
			return;
		}
		Identifier frame = Cosmetics.animatedCape(player.getGameProfile().name());
		if (frame == null) {
			return;
		}
		PlayerSkin skin = state.skin;
		ClientAsset.Texture cape = new ClientAsset.ResourceTexture(frame, frame);
		// Элитры без своей текстуры игра рисует текстурой плаща — тоже станут анимированными
		state.skin = new PlayerSkin(skin.body(), cape, skin.elytra(), skin.model(), skin.secure());
	}
}
