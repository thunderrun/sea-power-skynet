const radians=Math.PI/180;

/** Great-circle distance and course from the first fix. Inputs are in radians. */
export function groundDisplacement(a:{lat:number;lon:number},b:{lat:number;lon:number}){
  const dLon=b.lon-a.lon,dLat=b.lat-a.lat;
  const h=Math.sin(dLat/2)**2+Math.cos(a.lat)*Math.cos(b.lat)*Math.sin(dLon/2)**2;
  const distance=2*3440.065*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))));
  const deg=Math.atan2(Math.sin(dLon)*Math.cos(b.lat),Math.cos(a.lat)*Math.sin(b.lat)-Math.sin(a.lat)*Math.cos(b.lat)*Math.cos(dLon))/radians;
  return {distance,course:(Math.round(deg)+360)%360};
}

/** Great-circle distance (nmi) and true bearing (degrees) between [lon, lat] coordinates. */
export function coordDisplacement(a:[number,number],b:[number,number]){
  return groundDisplacement({lat:a[1]*radians,lon:a[0]*radians},{lat:b[1]*radians,lon:b[0]*radians});
}

/** Destination [lon, lat] at true bearing (degrees) and distance (nmi) from origin [lon, lat]. */
export function destinationCoord(origin:[number,number],bearingDeg:number,distanceNmi:number):[number,number]{
  const lat=origin[1]*radians,arc=distanceNmi/3440.065,heading=bearingDeg*radians;
  const dest=Math.asin(Math.max(-1,Math.min(1,Math.sin(lat)*Math.cos(arc)+Math.cos(lat)*Math.sin(arc)*Math.cos(heading))));
  const lon=origin[0]+Math.atan2(Math.sin(heading)*Math.sin(arc)*Math.cos(lat),Math.cos(arc)-Math.sin(lat)*Math.sin(dest))/radians;
  return [((lon+540)%360)-180,dest/radians];
}
