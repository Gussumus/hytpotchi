import { scenes } from './localArt'
import sakura from '../assets/profile/sakura.jpg'
import harbor from '../assets/profile/harbor.jpg'
import orbitals from '../assets/profile/orbitals.jpg'
import oasis from '../assets/profile/oasis.jpg'
import summit from '../assets/profile/summit.jpg'
import mushroom from '../assets/profile/mushroom.jpg'

const backgrounds:Record<string,string>={polar:scenes[1].url,rose:scenes[2].url,sakura,harbor,orbitals,oasis,summit,mushroom}
export function profileBackdrop(id?:string,fallback=1){
  return id && Object.hasOwn(backgrounds,id)?backgrounds[id]:scenes[fallback].url
}
