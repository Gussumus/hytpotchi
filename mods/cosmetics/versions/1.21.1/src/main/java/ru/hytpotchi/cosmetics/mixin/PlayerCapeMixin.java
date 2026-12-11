package ru.hytpotchi.cosmetics.mixin;

import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.resources.PlayerSkin;
import net.minecraft.resources.ResourceLocation;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import ru.hytpotchi.cosmetics.CosmeticsClient;

/**
 * Анимированный плащ Plus: с 1.20.2 скин, плащ и элитры игрока — один PlayerSkin. Подменяем в нём
 * плащ на нынешний кадр; дальше плащ рисует сама игра (и элитрами без своей текстуры).
 */
@Mixin(AbstractClientPlayer.class)
abstract class PlayerCapeMixin {
	@Inject(method = "getSkin", at = @At("RETURN"), cancellable = true)
	private void hytpotchi$animatedCape(CallbackInfoReturnable<PlayerSkin> cir) {
		ResourceLocation frame = CosmeticsClient.animatedCape(((AbstractClientPlayer) (Object) this).getGameProfile().getName());
		PlayerSkin skin = cir.getReturnValue();
		if (frame != null && skin != null) {
			cir.setReturnValue(new PlayerSkin(skin.texture(), skin.textureUrl(), frame, skin.elytraTexture(), skin.model(), skin.secure()));
		}
	}
}
