// The account application and its cookies stay at the original HTTPS origin.
// Its home link should return to the current game, not the retired landing page.
function backHome () {
  if (!location.hash || location.hash === '#home') location.replace('/')
}
backHome()
window.addEventListener('hashchange', backHome)
